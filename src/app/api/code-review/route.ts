import { aiReviewKeyError, runAiCodeReview } from "@/lib/ai-review-provider";
import { filterAndCapDiff, isReviewablePath, REF_PATTERNS, type CodeReviewReport } from "@/lib/code-review";
import { isLocalhost } from "@/lib/fleet-paths";
import { git, readUntracked, resolveRepoCwd, syntheticAddition } from "@/lib/local-git-helpers";
import { supabase } from "@/lib/supabase";

// Worst case: sign-in check (5s) + GitHub (8s) + AI (45s).
export const maxDuration = 60;

const AUTH_TIMEOUT_MS = 5000;
const GITHUB_TIMEOUT_MS = 8000;
const MAX_BODY_CHARS = 10_000;
const MAX_RAW_DIFF_CHARS = 4_000_000;
const MAX_TRACKED_FILES = 500;
const MAX_UNTRACKED_FILES = 100;
const FILES_PER_GIT_CALL = 50;
// Off localhost only. In memory, so it is per server instance and resets on a cold start: it slows bursts, but it is
// not a persistent rate limit.
const BURST_LIMIT = 5;
const BURST_WINDOW_MS = 60_000;

// SSRF guard: GitHub requests only ever go to this host, with a validated owner, repo and ref in the path.
const API_HOST = "https://api.github.com";
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,255}$/;
const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;

const PRIVATE_ADVICE =
  "On the free Gemini tier, Google may use submitted prompts to improve its products and human reviewers may read them. " +
  "To allow private code, set REVIEW_PROVIDER_ZERO_RETENTION=true (paid, zero-retention key) or REVIEW_ALLOW_PRIVATE_FREE_TIER=true on the server.";

type Repo = { owner: string; repo: string };
type ReviewRequest =
  | { source: "local"; projectId: string; isPublic?: boolean }
  | ({ source: "github"; refType: "pr" | "commit"; ref: string; token: string; isPublic?: boolean } & Repo);

const HEADERS = { "Cache-Control": "private, no-store" };
const fail = (status: number, code: string, error: string, extra: Record<string, string> = {}) =>
  Response.json({ ok: false, code, error }, { status, headers: { ...HEADERS, ...extra } });
const privateBlocked = (reason: string) => fail(403, "private_blocked", `${reason} ${PRIVATE_ADVICE}`);

// ---------------------------------------------------------------- caller checks

// Vercel never serves this app as "localhost", so a Host header that says so there is not trusted.
const isLocalRequest = (request: Request) => !process.env.VERCEL && isLocalhost(request.headers.get("host"));

async function verifiedUserId(request: Request): Promise<string | null> {
  const jwt = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9._-]{1,8192})$/)?.[1];
  if (!jwt || !supabase) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), AUTH_TIMEOUT_MS);
    });
    const result = await Promise.race([supabase.auth.getUser(jwt), expired]);
    return result && !result.error ? (result.data.user?.id ?? null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const recentRemoteCalls: number[] = [];

function overBurstLimit(now = Date.now()): boolean {
  while (recentRemoteCalls.length > 0 && now - recentRemoteCalls[0] >= BURST_WINDOW_MS) recentRemoteCalls.shift();
  if (recentRemoteCalls.length >= BURST_LIMIT) return true;
  recentRemoteCalls.push(now);
  return false;
}

// ---------------------------------------------------------------- input

function parseRepo(input: string): Repo | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  // The URL is only read for owner/repo; requests are always rebuilt against API_HOST.
  if (!["https:", "http:"].includes(url.protocol) || !["github.com", "www.github.com"].includes(url.hostname.toLowerCase())) return null;
  const [owner, rawRepo] = url.pathname.split("/").filter(Boolean);
  const repo = rawRepo?.replace(/\.git$/i, "");
  if (!owner || !repo || [owner, repo].some((part) => !NAME_PATTERN.test(part) || part === "." || part === "..")) return null;
  return { owner, repo };
}

// A string is the reason the body was rejected. Only the listed fields are ever read.
function parseBody(body: unknown): ReviewRequest | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Expected a JSON object.";
  const { source, projectId, isPublic, githubUrl, refType, ref, token } = body as Record<string, unknown>;
  if (isPublic !== undefined && typeof isPublic !== "boolean") return "isPublic must be true or false.";
  if (source === "local") {
    return typeof projectId === "string" && PROJECT_ID_PATTERN.test(projectId) ? { source, projectId, isPublic } : "Invalid projectId.";
  }
  if (source !== "github") return 'source must be "local" or "github".';
  const repo = typeof githubUrl === "string" ? parseRepo(githubUrl) : null;
  if (!repo) return "githubUrl must look like https://github.com/owner/repo.";
  if (refType !== "pr" && refType !== "commit") return 'refType must be "pr" or "commit".';
  if (typeof ref !== "string" || !REF_PATTERNS[refType].test(ref.trim())) {
    return refType === "pr" ? "ref must be a pull request number." : "ref must be a commit SHA (7 to 40 hex characters).";
  }
  if (token !== undefined && (typeof token !== "string" || (token.trim() !== "" && !TOKEN_PATTERN.test(token.trim())))) {
    return "That does not look like a GitHub token.";
  }
  return { source, ...repo, refType, ref: ref.trim().toLowerCase(), token: typeof token === "string" ? token.trim() : "", isPublic };
}

// ---------------------------------------------------------------- GitHub

const github = (path: string, token: string, accept: string) =>
  fetch(`${API_HOST}${path}`, {
    headers: { "User-Agent": "collab-workspace", Accept: accept, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });

// The server's own token can read every repo its owner can, so this route only ever uses it for this machine.
function localServerToken(): string {
  const token = process.env.GITHUB_TOKEN?.trim() ?? "";
  return TOKEN_PATTERN.test(token) ? token : "";
}

function githubError(status: number): Response {
  if (status === 401) return fail(401, "github_auth", "GitHub rejected that token. Check that it is valid and has not expired.");
  if (status === 404) return fail(404, "github_not_found", "Repository, pull request or commit not found, or it is private. A private repo needs a token that can read it.");
  if (status === 403 || status === 429) return fail(429, "github_limit", "GitHub refused the request, usually because of its rate limit. Try again in a few minutes.");
  if (status === 406 || status === 422) return fail(422, "github_diff", "GitHub cannot produce this diff. It may be too large, or the commit does not exist.");
  return fail(502, "github_error", `GitHub returned an error (${status}).`);
}

async function readGithubDiff(input: Extract<ReviewRequest, { source: "github" }>, token: string, allowPrivate: boolean): Promise<string | Response> {
  const base = `/repos/${input.owner}/${input.repo}`;
  const target = input.refType === "pr" ? `${base}/pulls/${input.ref}` : `${base}/commits/${input.ref}`;
  try {
    const [metaRes, diffRes] = await Promise.all([
      github(base, token, "application/vnd.github+json"),
      github(target, token, "application/vnd.github.v3.diff"),
    ]);
    if (!metaRes.ok) return githubError(metaRes.status);
    const meta = (await metaRes.json()) as { private?: boolean };
    // GitHub's answer decides, whatever the client said. Anything but a clear "public" counts as private.
    if (!allowPrivate && meta.private !== false) return privateBlocked("GitHub reports this repository as private.");
    return diffRes.ok ? (await diffRes.text()).slice(0, MAX_RAW_DIFF_CHARS) : githubError(diffRes.status);
  } catch {
    return fail(502, "github_error", "Could not reach GitHub. Check your connection and try again.");
  }
}

// ---------------------------------------------------------------- local working tree

const ORIGIN_PATTERN = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)\/?$/;

type Visibility =
  | { kind: "public" }
  | { kind: "private" } // GitHub answered, and did not say the repo is public
  | { kind: "unknown" }
  | { kind: "limited"; resetsAt: Date | null };

// "Retry-After" is seconds from now; "x-ratelimit-reset" is a Unix time in seconds.
function rateLimitReset(headers: Headers): Date | null {
  const wait = Number(headers.get("retry-after"));
  if (wait > 0) return new Date(Date.now() + wait * 1000);
  const reset = Number(headers.get("x-ratelimit-reset"));
  return reset > 0 ? new Date(reset * 1000) : null;
}

async function lookUpVisibility(repo: Repo, token: string): Promise<Visibility> {
  try {
    const res = await github(`/repos/${repo.owner}/${repo.repo}`, token, "application/vnd.github+json");
    if (res.ok) {
      // Only an explicit "private": false counts: with a token, a private repo is readable too.
      return ((await res.json()) as { private?: boolean }).private === false ? { kind: "public" } : { kind: "private" };
    }
    // GitHub uses 403 both for "not allowed" and for its rate limit, so a 403 needs one of the rate-limit signs.
    const limited =
      res.status === 429 ||
      (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(await res.text())));
    return limited ? { kind: "limited", resetsAt: rateLimitReset(res.headers) } : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

function rateLimited(resetsAt: Date | null, tokenTried: boolean): Response {
  // Local reviews only, so the server's clock and time zone are the user's.
  const when = resetsAt ? ` (resets at ${resetsAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ")})` : "";
  const advice = tokenTried
    ? "The GITHUB_TOKEN on this server could not check this repository either. Wait for reset or check that token."
    : "Wait for reset or add a read-only GITHUB_TOKEN to .env.local.";
  const seconds = resetsAt ? Math.max(1, Math.ceil((resetsAt.getTime() - Date.now()) / 1000)) : 0;
  return fail(429, "github_limit", `GitHub anonymous rate limit reached${when}. ${advice}`, seconds ? { "Retry-After": String(seconds) } : {});
}

// A project's "public" flag defaults to true, so a local diff also needs proof that GitHub calls the origin repo
// public. The check is anonymous; the server token is only used once the anonymous allowance has run out.
// Returns the response that blocks the review, or null to let it through. (The remote URL may hold credentials, so it
// is never logged or returned.)
async function publicOriginBlock(cwd: string): Promise<Response | null> {
  const unconfirmed = () => privateBlocked("Could not confirm that this folder's GitHub origin is a public repository.");
  const remote = (await git(cwd, ["remote", "get-url", "origin"]))?.trim() ?? "";
  const slug = remote.match(ORIGIN_PATTERN)?.[1];
  const repo = slug ? parseRepo(`https://github.com/${slug}`) : null;
  if (!repo) return unconfirmed();

  const anonymous = await lookUpVisibility(repo, "");
  if (anonymous.kind !== "limited") return anonymous.kind === "public" ? null : unconfirmed();

  const token = localServerToken();
  if (!token) return rateLimited(anonymous.resetsAt, false);
  const authenticated = await lookUpVisibility(repo, token);
  if (authenticated.kind === "public") return null;
  return authenticated.kind === "private" ? unconfirmed() : rateLimited(anonymous.resetsAt, true);
}

const fileNames = (out: string) => out.split("\0").filter((name) => name !== "" && isReviewablePath(name));

// Uncommitted changes (staged, unstaged and untracked). Secrets, lockfiles and binaries are never even read.
async function readWorkingTreeDiff(cwd: string): Promise<{ raw: string; skipped: string[] } | null> {
  const hasHead = (await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])) !== null;
  const base = hasHead ? "HEAD" : "--cached";
  const [changedOut, untrackedOut] = await Promise.all([
    git(cwd, ["diff", "--name-only", "-z", "--no-renames", base]),
    git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  if (changedOut === null || untrackedOut === null) return null;

  const tracked = fileNames(changedOut);
  const untracked = fileNames(untrackedOut);
  const skipped = [...tracked.slice(MAX_TRACKED_FILES), ...untracked.slice(MAX_UNTRACKED_FILES)];
  const parts: string[] = [];
  const wanted = tracked.slice(0, MAX_TRACKED_FILES);
  for (let i = 0; i < wanted.length; i += FILES_PER_GIT_CALL) {
    // Fixed prefixes keep a personal git config from changing the headers the filter reads.
    const diff = await git(cwd, [
      "--literal-pathspecs",
      "-c",
      "core.quotepath=off",
      "diff",
      base,
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--",
      ...wanted.slice(i, i + FILES_PER_GIT_CALL),
    ]);
    if (diff === null) return null;
    parts.push(diff);
  }
  for (const rel of untracked.slice(0, MAX_UNTRACKED_FILES)) {
    const content = await readUntracked(cwd, rel);
    if (content.kind === "too-large") skipped.push(rel);
    else if (content.kind === "text") parts.push(syntheticAddition(rel, content));
  }
  return { raw: parts.map((part) => (part.endsWith("\n") ? part : `${part}\n`)).join(""), skipped };
}

// ---------------------------------------------------------------- handler

async function review(request: Request): Promise<Response> {
  const local = isLocalRequest(request);
  if (!local) {
    if (!(await verifiedUserId(request))) return fail(401, "unauthorized", "Sign in to run an AI review.");
    if (overBurstLimit()) return fail(429, "burst_limit", "Too many reviews in a short time. Wait a minute and try again.", { "Retry-After": "60" });
  }

  // Requiring JSON means another website cannot send this request from a visitor's browser without a CORS preflight.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail(415, "bad_request", "Send the request as application/json.");
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return fail(400, "bad_request", "The request is too large.");
    body = JSON.parse(text);
  } catch {
    return fail(400, "bad_request", "Invalid JSON.");
  }
  const input = parseBody(body);
  if (typeof input === "string") return fail(400, "bad_request", input);
  if (input.source === "local" && !local) return fail(403, "local_only", "Reviewing the local working tree is only available on localhost.");

  const allowPrivate = process.env.REVIEW_PROVIDER_ZERO_RETENTION === "true" || process.env.REVIEW_ALLOW_PRIVATE_FREE_TIER === "true";
  if (!allowPrivate && (input.isPublic === false || (input.source === "local" && input.isPublic !== true))) {
    return privateBlocked("This project is not marked public, so its code is not sent to the AI provider.");
  }
  const keyError = aiReviewKeyError();
  if (keyError) return fail(keyError.status, keyError.code, keyError.error);

  let raw: string;
  let skipped: string[] = [];
  let target: string;
  if (input.source === "local") {
    const cwd = await resolveRepoCwd(input.projectId);
    if (!cwd) return fail(404, "not_found", "Git repository not found on this machine.");
    const blocked = allowPrivate ? null : await publicOriginBlock(cwd);
    if (blocked) return blocked;
    const tree = await readWorkingTreeDiff(cwd);
    if (!tree) return fail(502, "git_error", "Git could not read the uncommitted changes. The diff may be too large.");
    ({ raw, skipped } = tree);
    target = `${input.projectId} working tree`;
  } else {
    const diff = await readGithubDiff(input, input.token || (local ? localServerToken() : ""), allowPrivate);
    if (typeof diff !== "string") return diff;
    raw = diff;
    target = `${input.owner}/${input.repo} ${input.refType === "pr" ? `PR #${input.ref}` : `commit ${input.ref.slice(0, 7)}`}`;
  }

  const filtered = filterAndCapDiff(raw);
  if (filtered.includedFiles.length === 0) {
    return fail(422, "no_changes", "There is nothing to review: no readable code changes after leaving out secrets, lockfiles and binary files.");
  }
  const truncatedFiles = [...filtered.truncatedFiles, ...skipped];
  const projectName = input.source === "local" ? input.projectId : `${input.owner}/${input.repo}`;
  const result = await runAiCodeReview({ projectName, target, diff: filtered.diff, truncatedFiles });
  if (!result.ok) return fail(result.status, result.code, result.error);

  const report: CodeReviewReport = {
    ...result.review,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    source: input.source,
    target,
    model: result.model,
    includedFiles: filtered.includedFiles,
    truncatedFiles,
  };
  return Response.json({ ok: true, report }, { headers: HEADERS });
}

export async function POST(request: Request) {
  try {
    return await review(request);
  } catch {
    return fail(500, "server_error", "The review failed unexpectedly.");
  }
}
