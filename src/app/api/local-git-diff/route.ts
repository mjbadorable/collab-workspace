import path from "node:path";
import { git, isBlockedPath, readUntracked, resolveRepoCwd, syntheticAddition } from "@/lib/local-git-helpers";
import { isLocalRequest, NO_STORE } from "@/lib/review-guards";

// Read-only: git is only asked for status and diffs, and file contents are only read to describe untracked files.

const MAX_DIFF_BYTES = 512 * 1024;

type ChangeStatus = "modified" | "added" | "deleted" | "untracked";
type ChangedFile = { path: string; status: ChangeStatus; insertions: number; deletions: number };

const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

// `git status --porcelain -z`: "XY path" records separated by NUL; a rename/copy is followed by its old path.
function parseStatus(out: string): { path: string; status: ChangeStatus }[] {
  const tokens = out.split("\0");
  const files: { path: string; status: ChangeStatus }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const record = tokens[i];
    if (record.length < 4) continue;
    const x = record[0];
    const y = record[1];
    const filePath = record.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") i++;
    const status: ChangeStatus = x === "?" ? "untracked" : x === "D" || y === "D" ? "deleted" : x === "A" ? "added" : "modified";
    files.push({ path: filePath, status });
  }
  return files;
}

// `git diff --numstat -z --no-renames`: "ins\tdel\tpath" records; binary files report "-" for both counts.
function parseNumstat(out: string): Map<string, { insertions: number; deletions: number }> {
  const stats = new Map<string, { insertions: number; deletions: number }>();
  for (const record of out.split("\0")) {
    const match = record.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/);
    if (!match) continue;
    stats.set(match[3], { insertions: match[1] === "-" ? 0 : Number(match[1]), deletions: match[2] === "-" ? 0 : Number(match[2]) });
  }
  return stats;
}

// Counts only hunk body lines, so a removed line that itself starts with "--" is not mistaken for a file header.
function countDiff(diff: string): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (line.startsWith("diff --git")) inHunk = false;
    else if (inHunk && line.startsWith("+")) insertions++;
    else if (inHunk && line.startsWith("-")) deletions++;
  }
  return { insertions, deletions };
}

async function listChanges(cwd: string): Promise<ChangedFile[]> {
  const [statusOut, numstatOut] = await Promise.all([
    git(cwd, ["status", "--porcelain", "-z", "-uall"]),
    // Fails before the first commit (no HEAD); every file then just reports 0/0.
    git(cwd, ["diff", "--numstat", "-z", "--no-renames", "HEAD"]),
  ]);
  const stats = parseNumstat(numstatOut ?? "");
  const entries = parseStatus(statusOut ?? "").filter((f) => !isBlockedPath(f.path));
  return Promise.all(
    entries.map(async (f): Promise<ChangedFile> => {
      if (f.status === "untracked") {
        const content = await readUntracked(cwd, f.path);
        return { ...f, insertions: content.kind === "text" ? content.lines.length : 0, deletions: 0 };
      }
      return { ...f, ...(stats.get(f.path) ?? { insertions: 0, deletions: 0 }) };
    })
  );
}

// Rejects anything that is not a plain repo-relative path.
function cleanRelative(raw: string): string | null {
  if (raw === "" || raw.includes("\0")) return null;
  const rel = raw.replace(/\\/g, "/");
  if (path.isAbsolute(rel) || path.win32.isAbsolute(rel) || rel.startsWith("/") || /^[a-z]:/i.test(rel)) return null;
  if (rel.split("/").some((part) => part === ".." || part === "." || part === "")) return null;
  return isBlockedPath(rel) ? null : rel;
}

// ?project=<id>            -> every uncommitted file with its +/- counts
// ?project=<id>&file=<rel> -> the unified diff of one of those files
export async function GET(request: Request) {
  // Working-tree contents are only served in local dev directly (never in production or via spoofed Host).
  if (!isLocalRequest(request)) return Response.json({ isLocal: false, files: [] }, { headers: NO_STORE });

  const params = new URL(request.url).searchParams;
  const projectId = params.get("project") ?? "collab-workspace";
  const rawFile = params.get("file");

  const cwd = await resolveRepoCwd(projectId);
  if (!cwd) return fail("Git repository not found on this machine", 404);

  const changes = await listChanges(cwd);

  if (rawFile === null) {
    return Response.json({ isLocal: true, clean: changes.length === 0, files: changes });
  }

  const rel = cleanRelative(rawFile);
  if (!rel) return fail("Access denied", 403);
  // Only files git reports as changed can be requested, so this is not a general file reader.
  const change = changes.find((c) => c.path === rel);
  if (!change) return fail("No uncommitted changes for this file", 404);

  let diff: string;
  if (change.status === "untracked") {
    diff = syntheticAddition(rel, await readUntracked(cwd, rel));
  } else {
    diff = (await git(cwd, ["diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--", rel])) ?? "";
  }
  const truncated = diff.length > MAX_DIFF_BYTES;
  if (truncated) diff = diff.slice(0, MAX_DIFF_BYTES);
  const counts = change.status === "untracked" ? { insertions: change.insertions, deletions: 0 } : countDiff(diff);
  return Response.json({
    isLocal: true,
    file: rel,
    status: change.status,
    diff,
    truncated,
    insertions: truncated ? change.insertions : counts.insertions,
    deletions: truncated ? change.deletions : counts.deletions,
  });
}
