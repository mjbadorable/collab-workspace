// Guard tests for POST /api/code-review. Every network call (Supabase auth, GitHub, Gemini) is faked: nothing leaves
// the machine.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake-project.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";

const { POST, maxDuration } = await import("../src/app/api/code-review/route.ts");

const AI_KEY = "test-ai-key";
const PAT = "ghp_requestTokenForTests00000";
const SERVER_PAT = "ghp_serverTokenForTests000000";
const GOOD_JWT = "good.jwt.value";

const review = { summary: "ok", effort: 1, mergeRisk: "low", walkthrough: [], sequence: [], findings: [] };
const DIFF = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-A\n+SECRET_VALUE\n";

let calls;
let repoIsPrivate;
let githubStatus;
let diffText;
let githubReply; // when set, answers GitHub requests itself: (headers) => Response
globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url ?? input);
  const headers = Object.fromEntries(new Headers(init.headers ?? input?.headers));
  calls.push({ url, headers, body: init.body ?? null });
  if (url.startsWith("https://fake-project.supabase.co/auth/v1/user")) {
    return headers.authorization === `Bearer ${GOOD_JWT}`
      ? Response.json({ id: "user-1", aud: "authenticated", email: "someone@example.com" })
      : Response.json({ msg: "invalid JWT" }, { status: 401 });
  }
  if (url.startsWith("https://api.github.com/")) {
    if (githubReply) return githubReply(headers);
    if (githubStatus !== 200) return new Response("", { status: githubStatus });
    if (headers.accept === "application/vnd.github.v3.diff") return new Response(diffText);
    return Response.json({ private: repoIsPrivate });
  }
  if (url.startsWith("https://generativelanguage.googleapis.com/")) {
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(review) }] } }] });
  }
  throw new Error(`unexpected fetch: ${url}`);
};

const to = (host) => calls.filter((c) => c.url.includes(host));
const gemini = () => to("generativelanguage.googleapis.com");
const github = () => to("api.github.com");

async function post(body, { host = "localhost:3000", auth, contentType = "application/json" } = {}) {
  const headers = { host, ...(contentType ? { "content-type": contentType } : {}), ...(auth ? { authorization: auth } : {}) };
  const res = await POST(new Request("http://localhost/api/code-review", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
  assert.equal(res.headers.get("cache-control"), "private, no-store", `cache-control on ${res.status}`);
  const text = await res.text();
  for (const secret of [AI_KEY, PAT, SERVER_PAT]) assert.ok(!text.includes(secret), "a secret appeared in a response");
  return { status: res.status, body: JSON.parse(text) };
}

const gh = (over = {}) => ({ source: "github", githubUrl: "https://github.com/acme/widgets", refType: "pr", ref: "12", ...over });
const local = (over = {}) => ({ source: "local", projectId: "collab-workspace", isPublic: true, ...over });

beforeEach(() => {
  calls = [];
  repoIsPrivate = false;
  githubStatus = 200;
  diffText = DIFF;
  githubReply = null;
  for (const name of ["GEMINI_API_KEY", "REVIEW_MODEL", "REVIEW_PROVIDER_ZERO_RETENTION", "REVIEW_ALLOW_PRIVATE_FREE_TIER", "GITHUB_TOKEN", "GITHUB_TOKEN_ALLOW_REMOTE", "VERCEL"]) delete process.env[name];
});

describe("POST /api/code-review guards", () => {
  it("allows up to 60 seconds", () => assert.equal(maxDuration, 60));

  it("rejects invalid input with 400 before any network call", async () => {
    const bad = [
      "{not json",
      "[]",
      {},
      { source: "ftp" },
      local({ projectId: "../etc" }),
      local({ projectId: 7 }),
      local({ isPublic: "yes" }),
      gh({ githubUrl: "https://evil.example.com/acme/widgets" }),
      gh({ githubUrl: "https://github.com/acme" }),
      gh({ githubUrl: 5 }),
      gh({ refType: "branch" }),
      gh({ ref: "12/../../user" }),
      gh({ ref: "0" }),
      gh({ refType: "commit", ref: "zzzzzzz" }),
      gh({ refType: "commit", ref: "abc" }),
      gh({ token: "has spaces and\nnewlines in it" }),
      gh({ token: 123 }),
    ];
    for (const body of bad) {
      const res = await post(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.ok, false);
    }
    assert.equal(calls.length, 0);
  });

  it("requires a JSON content type, so another website cannot trigger a review with a simple request", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    assert.equal((await post(local(), { contentType: "text/plain" })).status, 415);
    assert.equal(calls.length, 0);
  });

  it("off localhost, answers 401 without a valid Supabase JWT", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const auth of [undefined, "Basic abc", "Bearer ", "Bearer bad.jwt"]) {
      const res = await post(gh(), { host: "www.collabworkspace.dev", auth });
      assert.equal(res.status, 401, String(auth));
    }
    assert.equal(github().length + gemini().length, 0);
  });

  it("does not trust a localhost Host header on Vercel", async () => {
    process.env.VERCEL = "1";
    assert.equal((await post(local(), { host: "localhost:3000" })).status, 401);
  });

  it("refuses the local source off localhost, even when signed in", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    const res = await post(local(), { host: "www.collabworkspace.dev", auth: `Bearer ${GOOD_JWT}` });
    assert.deepEqual([res.status, res.body.code], [403, "local_only"]);
    assert.equal(gemini().length, 0);
  });

  it("blocks a project marked private before calling anything", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const body of [gh({ isPublic: false }), local({ isPublic: false }), local({ isPublic: undefined })]) {
      const res = await post(body);
      assert.deepEqual([res.status, res.body.code], [403, "private_blocked"], JSON.stringify(body));
      assert.match(res.body.error, /free/i);
    }
    assert.equal(calls.length, 0);
  });

  it("answers 503 when GEMINI_API_KEY is missing, before fetching any diff", async () => {
    for (const body of [gh(), local()]) {
      const res = await post(body);
      assert.deepEqual([res.status, res.body.code], [503, "missing_key"]);
    }
    assert.equal(calls.length, 0);
  });

  it("blocks a repository GitHub reports as private, whatever the client claims", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    repoIsPrivate = true;
    const res = await post(gh({ isPublic: true, token: PAT }));
    assert.deepEqual([res.status, res.body.code], [403, "private_blocked"]);
    assert.equal(gemini().length, 0);
  });

  it("blocks a local repo that cannot be confirmed public, even if the project says it is", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const [status, isPrivate] of [[404, false], [403, false], [200, true]]) {
      calls = [];
      githubStatus = status;
      repoIsPrivate = isPrivate;
      const res = await post(local());
      assert.deepEqual([res.status, res.body.code], [403, "private_blocked"], `${status} ${isPrivate}`);
      assert.equal(gemini().length, 0);
      assert.ok(github().every((c) => !c.headers.authorization), "visibility is checked anonymously");
    }
  });

  const RESET = Math.floor(Date.now() / 1000) + 1800;
  const limitBody = { message: "API rate limit exceeded for 203.0.113.9. (But here's the good news: authenticated requests get a higher limit.)" };
  const limits = {
    "403 with no requests remaining": () => new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(RESET) } }),
    "403 with a rate-limit body": () => Response.json(limitBody, { status: 403 }),
    "429 with retry-after": () => new Response("", { status: 429, headers: { "retry-after": "120" } }),
  };
  const clock = (epochMs) => new Date(epochMs).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");

  it("reports a GitHub rate limit on the local public check as 429, not as private code", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const [name, reply] of Object.entries(limits)) {
      calls = [];
      githubReply = reply;
      const res = await post(local());
      assert.deepEqual([res.status, res.body.code], [429, "github_limit"], name);
      assert.match(res.body.error, /^GitHub anonymous rate limit reached/, name);
      assert.match(res.body.error, /Wait for reset or add a read-only GITHUB_TOKEN to \.env\.local\./, name);
      assert.doesNotMatch(res.body.error, /free Gemini|private|203\.0\.113/i, name);
      assert.equal(gemini().length, 0, name);
    }
  });

  it("says when the limit resets, if GitHub says so", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    githubReply = limits["403 with no requests remaining"];
    assert.ok((await post(local())).body.error.includes(`(resets at ${clock(RESET * 1000)})`));
    githubReply = limits["429 with retry-after"];
    const before = Date.now();
    const { body } = await post(local());
    assert.ok([before, Date.now()].some((t) => body.error.includes(`(resets at ${clock(t + 120_000)})`)), body.error);
    githubReply = limits["403 with a rate-limit body"];
    assert.doesNotMatch((await post(local())).body.error, /resets at/);
  });

  it("still treats an ordinary 403 as unconfirmed, so private code stays blocked", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    githubReply = () => Response.json({ message: "Resource not accessible" }, { status: 403, headers: { "x-ratelimit-remaining": "57" } });
    const res = await post(local());
    assert.deepEqual([res.status, res.body.code], [403, "private_blocked"]);
    assert.equal(gemini().length, 0);
  });

  describe("when the anonymous check is rate limited and the server has a GITHUB_TOKEN", () => {
    const withToken = (tokenReply) => (headers) => (headers.authorization ? tokenReply() : limits["403 with no requests remaining"]());
    beforeEach(() => {
      process.env.GEMINI_API_KEY = AI_KEY;
      process.env.GITHUB_TOKEN = SERVER_PAT;
    });

    it("asks again with the token and lets a public repo through", async () => {
      githubReply = withToken(() => Response.json({ private: false }));
      const res = await post(local());
      // 200 with uncommitted changes, 422 on a clean checkout: either way the gate opened.
      assert.ok([200, 422].includes(res.status), `${res.status} ${res.body.error}`);
      assert.deepEqual(github().map((c) => c.headers.authorization ?? null), [null, `Bearer ${SERVER_PAT}`]);
      assert.ok(!JSON.stringify(gemini()).includes(SERVER_PAT));
    });

    it("keeps a private repo blocked even though the token can read it", async () => {
      for (const body of [{ private: true }, {}]) {
        githubReply = withToken(() => Response.json(body));
        const res = await post(local());
        assert.deepEqual([res.status, res.body.code], [403, "private_blocked"], JSON.stringify(body));
        assert.equal(gemini().length, 0);
      }
    });

    it("reports the rate limit when the token cannot help", async () => {
      for (const reply of [limits["403 with no requests remaining"], () => new Response("", { status: 401 }), () => new Response("", { status: 404 })]) {
        githubReply = withToken(reply);
        const res = await post(local());
        assert.deepEqual([res.status, res.body.code], [429, "github_limit"]);
        assert.match(res.body.error, /GITHUB_TOKEN/);
        assert.equal(gemini().length, 0);
      }
    });

    it("does not spend the token while anonymous requests still work", async () => {
      githubReply = () => Response.json({ private: true });
      await post(local());
      assert.ok(github().length === 1 && !github()[0].headers.authorization);
    });
  });

  it("lets either opt-in review a private repo", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    repoIsPrivate = true;
    for (const name of ["REVIEW_PROVIDER_ZERO_RETENTION", "REVIEW_ALLOW_PRIVATE_FREE_TIER"]) {
      process.env[name] = "true";
      assert.equal((await post(gh({ isPublic: false, token: PAT }))).status, 200, name);
      delete process.env[name];
    }
  });

  it("reviews a public PR: filtered diff to Gemini, PAT to GitHub only", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    const res = await post(gh({ token: PAT }));
    assert.equal(res.status, 200, res.body.error);
    assert.equal(res.body.report.source, "github");
    assert.equal(res.body.report.target, "acme/widgets PR #12");
    assert.deepEqual(res.body.report.includedFiles, ["src/a.ts"]);
    assert.ok(res.body.report.id && res.body.report.createdAt);
    assert.ok(github().some((c) => c.url === "https://api.github.com/repos/acme/widgets/pulls/12" && c.headers.accept === "application/vnd.github.v3.diff"));
    assert.ok(github().every((c) => c.headers.authorization === `Bearer ${PAT}` && !c.url.includes(PAT)));
    const [ai] = gemini();
    assert.ok(!ai.body.includes("SECRET_VALUE"));
    assert.ok(!JSON.stringify(ai).includes(PAT));
  });

  it("uses the commits endpoint for a commit", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    const res = await post(gh({ refType: "commit", ref: "ABC1234" }));
    assert.equal(res.status, 200, res.body.error);
    assert.ok(github().some((c) => c.url === "https://api.github.com/repos/acme/widgets/commits/abc1234"));
  });

  it("uses the server GITHUB_TOKEN only for localhost, even if remote use is allowed elsewhere", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    process.env.GITHUB_TOKEN = SERVER_PAT;
    process.env.GITHUB_TOKEN_ALLOW_REMOTE = "true";
    await post(gh());
    assert.ok(github().every((c) => c.headers.authorization === `Bearer ${SERVER_PAT}`));
    calls = [];
    await post(gh(), { host: "www.collabworkspace.dev", auth: `Bearer ${GOOD_JWT}` });
    assert.ok(github().length > 0);
    assert.ok(github().every((c) => !c.headers.authorization));
  });

  it("reports GitHub failures and empty diffs without calling Gemini", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const [status, expected] of [[404, 404], [401, 401], [403, 429], [406, 422], [500, 502]]) {
      githubStatus = status;
      assert.equal((await post(gh())).status, expected, String(status));
    }
    githubStatus = 200;
    diffText = "diff --git a/package-lock.json b/package-lock.json\n@@ -1 +1 @@\n-a\n+b\n";
    assert.equal((await post(gh())).status, 422);
    assert.equal(gemini().length, 0);
  });

  it("caps bursts from signed-in remote callers", async () => {
    const statuses = [];
    for (let i = 0; i < 8; i++) statuses.push((await post(gh(), { host: "www.collabworkspace.dev", auth: `Bearer ${GOOD_JWT}` })).status);
    assert.equal(statuses.at(-1), 429);
    assert.ok(statuses.filter((s) => s !== 429).length <= 5, statuses.join(","));
  });
});

// ---------------------------------------------------------------- Phase 3: POST /api/code-review/chat

const chatRoute = await import("../src/app/api/code-review/chat/route.ts");

async function ask(body, { host = "localhost:3000", auth, contentType = "application/json" } = {}) {
  const headers = { host, ...(contentType ? { "content-type": contentType } : {}), ...(auth ? { authorization: auth } : {}) };
  const res = await chatRoute.POST(new Request("http://localhost/api/code-review/chat", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
  assert.equal(res.headers.get("cache-control"), "private, no-store", `cache-control on ${res.status}`);
  const text = await res.text();
  assert.ok(!text.includes(AI_KEY), "the key appeared in a response");
  return { status: res.status, body: JSON.parse(text) };
}

const question = (over = {}) => ({ context: "Saved review: Adds a guard.", question: "Explain the highest-risk finding", isPublic: true, ...over });

describe("POST /api/code-review/chat guards", () => {
  it("allows up to 60 seconds", () => assert.equal(chatRoute.maxDuration, 60));

  it("rejects invalid input with 400 before any network call", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    const bad = [
      "{not json",
      "[]",
      {},
      question({ question: "" }),
      question({ question: "   " }),
      question({ question: "x".repeat(1501) }),
      question({ question: 5 }),
      question({ context: "" }),
      question({ context: ["a"] }),
      question({ context: "é".repeat(10_000) }),
      question({ isPublic: "yes" }),
      JSON.stringify(question({ context: "x".repeat(40_000) })),
    ];
    for (const body of bad) {
      const res = await ask(body);
      assert.equal(res.status, 400, (typeof body === "string" ? body : JSON.stringify(body)).slice(0, 80));
    }
    assert.equal(calls.length, 0);
  });

  it("requires JSON", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    assert.equal((await ask(question(), { contentType: "text/plain" })).status, 415);
    assert.equal(calls.length, 0);
  });

  it("off localhost, answers 401 without a valid Supabase JWT, and does not trust localhost on Vercel", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const auth of [undefined, "Basic abc", "Bearer bad.jwt"]) assert.equal((await ask(question(), { host: "www.collabworkspace.dev", auth })).status, 401);
    process.env.VERCEL = "1";
    assert.equal((await ask(question())).status, 401);
    assert.equal(gemini().length, 0);
  });

  it("blocks a project not marked public unless the server opts in", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const isPublic of [false, undefined]) {
      const res = await ask(question({ isPublic }));
      assert.deepEqual([res.status, res.body.code], [403, "private_blocked"]);
    }
    assert.equal(gemini().length, 0);
    for (const name of ["REVIEW_PROVIDER_ZERO_RETENTION", "REVIEW_ALLOW_PRIVATE_FREE_TIER"]) {
      process.env[name] = "true";
      assert.equal((await ask(question({ isPublic: false }))).status, 200, name);
      delete process.env[name];
    }
  });

  it("answers 503 when GEMINI_API_KEY is missing", async () => {
    const res = await ask(question());
    assert.deepEqual([res.status, res.body.code], [503, "missing_key"]);
    assert.equal(calls.length, 0);
  });

  it("returns the reply for a valid question, from localhost or a signed-in caller", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    for (const opts of [{}, { host: "www.collabworkspace.dev", auth: `Bearer ${GOOD_JWT}` }]) {
      const res = await ask(question(), opts);
      assert.equal(res.status, 200, res.body.error);
      assert.equal(typeof res.body.reply, "string");
    }
    const sent = JSON.parse(gemini()[0].body).contents[0].parts[0].text;
    assert.ok(sent.includes("Adds a guard.") && sent.includes("Explain the highest-risk finding"));
  });

  it("caps bursts from signed-in remote callers, separately from reviews", async () => {
    process.env.GEMINI_API_KEY = AI_KEY;
    const statuses = [];
    for (let i = 0; i < 14; i++) statuses.push((await ask(question(), { host: "www.collabworkspace.dev", auth: `Bearer ${GOOD_JWT}` })).status);
    assert.equal(statuses.at(-1), 429);
    assert.ok(statuses.filter((s) => s === 200).length <= 10, statuses.join(","));
  });
});
