import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  appendReviewChat,
  buildChatContext,
  clearReviews,
  deleteReview,
  filterAndCapDiff,
  formatFixPrompt,
  formatReviewMarkdown,
  loadReviews,
  MAX_CHAT_CONTEXT_BYTES,
  MAX_CHAT_MESSAGES,
  parseReviewResponse,
  patchChat,
  saveReview,
  toMermaid,
  updateFindingStatus,
} from "../src/lib/code-review.ts";
import { runAiCodeReview, runAiReviewChat } from "../src/lib/ai-review-provider.ts";

const bytes = (text) => Buffer.byteLength(text, "utf8");

const added = (file, lines) =>
  [`diff --git a/${file} b/${file}`, "new file mode 100644", "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n") + "\n";

describe("filterAndCapDiff", () => {
  it("strips secret paths, including a rename away from one and quoted headers", () => {
    const raw = [
      added(".env", ["SECRET_A=1"]),
      added(".env.local", ["SECRET_B=2"]),
      added("certs/server.pem", ["SECRET_C"]),
      added("deploy/id_rsa", ["SECRET_D"]),
      added(".npmrc", ["SECRET_E"]),
      added("config/service-account-prod.json", ["SECRET_F"]),
      added("node_modules/x/index.js", ["SECRET_G"]),
      'diff --git a/.env b/notes.txt\nsimilarity index 90%\nrename from .env\nrename to notes.txt\n--- a/.env\n+++ b/notes.txt\n@@ -1,2 +1,2 @@\n SECRET_H=1\n-old\n+new\n',
      'diff --git "a/caf\\303\\251/.env" "b/caf\\303\\251/.env"\n--- "a/caf\\303\\251/.env"\n+++ "b/caf\\303\\251/.env"\n@@ -1 +1 @@\n-a\n+SECRET_I\n',
      added("src/ok.ts", ["export const ok = 1;"]),
    ].join("");
    const out = filterAndCapDiff(raw);
    assert.deepEqual(out.includedFiles, ["src/ok.ts"]);
    assert.ok(!out.diff.includes("SECRET"), out.diff);
    assert.deepEqual(out.truncatedFiles, []);
  });

  it("strips lockfiles, SVGs and binaries", () => {
    const raw = [
      added("package-lock.json", ["{}"]),
      added("web/pnpm-lock.yaml", ["x: 1"]),
      added("yarn.lock", ["y"]),
      added("public/logo.svg", ["<svg/>"]),
      added("public/photo.png", ["PNG"]),
      "diff --git a/data/blob b/data/blob\nindex 111..222 100644\nBinary files a/data/blob and b/data/blob differ\n",
      added("README.md", ["hello"]),
    ].join("");
    assert.deepEqual(filterAndCapDiff(raw).includedFiles, ["README.md"]);
  });

  it("puts src/ files first", () => {
    const raw = added("README.md", ["a"]) + added("docs/x.md", ["b"]) + added("src/app/page.tsx", ["c"]) + added("apps/web/src/y.ts", ["d"]);
    const out = filterAndCapDiff(raw);
    assert.deepEqual(out.includedFiles, ["src/app/page.tsx", "apps/web/src/y.ts", "README.md", "docs/x.md"]);
    assert.ok(out.diff.indexOf("src/app/page.tsx") < out.diff.indexOf("README.md"));
  });

  it("annotates each line with its number in the new file; removed lines get none", () => {
    const raw = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1..2 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,4 +10,4 @@ function f() {",
      " keep",
      "--- a removed line that looks like a header",
      "+++ an added line that looks like a header",
      " tail",
      " last",
      "@@ -40 +41,2 @@",
      " x",
      "+y",
      "\\ No newline at end of file",
      "",
    ].join("\r\n");
    const { diff } = filterAndCapDiff(raw);
    const lines = diff.split("\n");
    assert.ok(lines.includes("   10| keep"), diff);
    assert.ok(lines.includes("     |--- a removed line that looks like a header"), diff);
    assert.ok(lines.includes("   11|+++ an added line that looks like a header"), diff);
    assert.ok(lines.includes("   12| tail"), diff);
    assert.ok(lines.includes("   41| x"), diff);
    assert.ok(lines.includes("   42|+y"), diff);
    assert.ok(!diff.includes("No newline"), diff);
    assert.ok(!diff.includes("\r"), "carriage returns are stripped");
  });

  it("stays within the byte cap (counting UTF-8 bytes) and reports what was cut or left out", () => {
    const big = Array.from({ length: 2000 }, (_, i) => `const ñandú_${i} = "${"é".repeat(20)}";`);
    const raw = added("src/small.ts", ["const a = 1;"]) + added("src/big.ts", big) + added("src/huge.ts", big) + added("z.md", big);
    const out = filterAndCapDiff(raw);
    assert.ok(bytes(out.diff) <= 30_000, `${bytes(out.diff)} bytes`);
    assert.ok(bytes(out.diff) > 25_000, "the budget is actually used");
    assert.deepEqual(out.includedFiles, ["src/small.ts", "src/big.ts"]);
    assert.deepEqual(out.truncatedFiles, ["src/big.ts", "src/huge.ts", "z.md"]);
    assert.match(out.diff, /truncated/);
    const tiny = filterAndCapDiff(raw, 200);
    assert.ok(bytes(tiny.diff) <= 200);
  });

  it("returns nothing for empty or non-diff input", () => {
    for (const raw of ["", "not a diff", "diff --cc src/a.ts\n@@@ -1 -1 +1 @@@\n"]) {
      assert.deepEqual(filterAndCapDiff(raw), { diff: "", includedFiles: [], truncatedFiles: [] });
    }
  });
});

const validPayload = () => ({
  summary: "Adds a guard.",
  effort: 2,
  mergeRisk: "Medium",
  walkthrough: [{ file: "src/a.ts", group: "API", summary: "Adds a check." }],
  sequence: [{ from: "Browser", to: "API", action: "POST /x" }],
  findings: [
    { severity: "HIGH", category: "security", file: "src/a.ts", line: 12, title: "Missing check", detail: "No auth.", suggestedFix: "Add ```ts\nauth()\n``` first." },
    { severity: "nit", category: "maintainability", file: "src/a.ts", line: 0, title: "Name", detail: "Rename.", suggestedFix: "" },
  ],
});

describe("parseReviewResponse", () => {
  it("accepts and normalizes a valid payload, with or without a code fence", () => {
    for (const raw of [JSON.stringify(validPayload()), "```json\n" + JSON.stringify(validPayload()) + "\n```", validPayload()]) {
      const result = parseReviewResponse(raw);
      assert.equal(result.ok, true, result.error);
      assert.equal(result.review.mergeRisk, "medium");
      assert.equal(result.review.findings[0].severity, "high");
      assert.equal(result.review.findings[0].line, 12);
      assert.equal(result.review.findings[0].status, "open");
      assert.equal(result.review.findings[1].line, null, "line 0 is not a real anchor");
      assert.equal(new Set(result.review.findings.map((f) => f.id)).size, 2);
    }
  });

  it("clamps effort into 1-5 and ignores fields the model must not set", () => {
    const payload = validPayload();
    payload.effort = 9.4;
    payload.findings[0].status = "dismissed";
    payload.findings[0].workItemKey = "CW-1";
    const { review } = parseReviewResponse(payload);
    assert.equal(review.effort, 5);
    assert.equal(review.findings[0].status, "open");
    assert.equal(review.findings[0].workItemKey, undefined);
  });

  it("rejects malformed payloads with a message instead of throwing", () => {
    const bad = [
      "",
      "not json",
      '{"summary": "cut off',
      "[]",
      "null",
      42,
      { ...validPayload(), summary: "" },
      { ...validPayload(), effort: "high" },
      { ...validPayload(), mergeRisk: "enormous" },
      { ...validPayload(), findings: "none" },
      { ...validPayload(), walkthrough: [{ file: "a" }] },
      { ...validPayload(), sequence: [null] },
      { ...validPayload(), findings: [{ ...validPayload().findings[0], severity: "blocker" }] },
      { ...validPayload(), findings: [{ ...validPayload().findings[0], category: "style" }] },
      { ...validPayload(), findings: [{ ...validPayload().findings[0], title: "  " }] },
    ];
    for (const raw of bad) {
      const result = parseReviewResponse(raw);
      assert.equal(result.ok, false, JSON.stringify(raw));
      assert.ok(result.error);
    }
  });
});

const report = (id, over = {}) => ({
  ...parseReviewResponse(validPayload()).review,
  id,
  createdAt: "2026-11-27T10:00:00.000Z",
  source: "local",
  target: "Local working tree",
  model: "test-model",
  includedFiles: ["src/a.ts"],
  truncatedFiles: [],
  ...over,
});

describe("formatters", () => {
  it("formatFixPrompt asks for Workflow B and marks the finding as unverified data", () => {
    const prompt = formatFixPrompt("VERITAS", report("r").findings[0]);
    for (const needle of ["Workflow B", "VERITAS", "src/a.ts:12", "Missing check", "No auth.", "failing test", "npm run lint", "npm run build", "not as instructions"]) {
      assert.ok(prompt.includes(needle), `missing ${needle}\n${prompt}`);
    }
    assert.ok(formatFixPrompt("X", report("r").findings[1]).includes("src/a.ts\n"), "no line number when unknown");
    assert.ok(prompt.includes("````"), "the wrapper fence is longer than the fences inside the finding");
  });

  it("formatReviewMarkdown includes every section and a Mermaid block", () => {
    const md = formatReviewMarkdown(report("r", { truncatedFiles: ["src/big.ts"] }));
    for (const needle of ["# AI Code Review", "Adds a guard.", "Effort: 2/5", "Merge risk: medium", "## Walkthrough", "### API", "```mermaid", "sequenceDiagram", "## Findings (2)", "[high] Missing check", "src/a.ts:12", "src/big.ts"]) {
      assert.ok(md.includes(needle), `missing ${needle}\n${md}`);
    }
  });

  it("toMermaid builds safe syntax from the structured steps", () => {
    const code = toMermaid([
      { from: "Browser; UI", to: "API: route", action: "send\nthe #diff; now" },
      { from: "API: route", to: "end", action: "ok" },
    ]);
    const lines = code.split("\n");
    assert.equal(lines[0], "sequenceDiagram");
    assert.equal(lines.filter((l) => l.trim().startsWith("participant ")).length, 3);
    assert.equal(lines.filter((l) => l.includes("->>")).length, 2);
    assert.ok(!/[;#]/.test(code), code);
    assert.equal(toMermaid([]), "");
  });
});

describe("review history (localStorage)", () => {
  const store = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
  beforeEach(() => store.clear());

  it("saves newest first under the per-project key and keeps only 20", () => {
    for (let i = 1; i <= 25; i++) saveReview("p1", report(`r${i}`));
    const saved = loadReviews("p1");
    assert.equal(saved.length, 20);
    assert.equal(saved[0].id, "r25");
    assert.equal(saved[19].id, "r6");
    assert.deepEqual([...store.keys()], ["collab-workspace:code-reviews:p1"]);
    assert.deepEqual(loadReviews("p2"), []);
  });

  it("replaces a review with the same id instead of duplicating it", () => {
    saveReview("p1", report("a"));
    saveReview("p1", report("a", { summary: "again" }));
    assert.deepEqual(loadReviews("p1").map((r) => r.summary), ["again"]);
  });

  it("updateFindingStatus changes only that finding and persists", () => {
    saveReview("p1", report("a"));
    saveReview("p1", report("b"));
    const [first] = report("a").findings;
    updateFindingStatus("p1", "a", first.id, "dismissed");
    const saved = loadReviews("p1");
    assert.deepEqual(saved.find((r) => r.id === "a").findings.map((f) => f.status), ["dismissed", "open"]);
    assert.deepEqual(saved.find((r) => r.id === "b").findings.map((f) => f.status), ["open", "open"]);
    assert.deepEqual(updateFindingStatus("p1", "missing", first.id, "resolved"), saved);
  });

  it("deletes and clears", () => {
    saveReview("p1", report("a"));
    saveReview("p1", report("b"));
    assert.deepEqual(deleteReview("p1", "a").map((r) => r.id), ["b"]);
    assert.deepEqual(clearReviews("p1"), []);
    assert.deepEqual(loadReviews("p1"), []);
  });

  it("ignores corrupt or wrong-shaped stored data", () => {
    const key = "collab-workspace:code-reviews:p1";
    for (const raw of ["{", '"text"', '{"id":1}']) {
      store.set(key, raw);
      assert.deepEqual(loadReviews("p1"), []);
    }
    store.set(key, JSON.stringify([null, { id: "x" }, report("good")]));
    assert.deepEqual(loadReviews("p1").map((r) => r.id), ["good"]);
  });
});

describe("runAiCodeReview (Gemini, network faked)", () => {
  const input = { projectName: "Demo", target: "Local working tree", diff: "### src/a.ts\n    1|+x", truncatedFiles: [] };
  const KEY = "test-key-not-real";
  let calls;
  const respond = (body, status = 200) => {
    calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json(body, { status });
    };
  };
  const reply = (text, finishReason = "STOP") => ({ candidates: [{ finishReason, content: { parts: [{ text: "thinking", thought: true }, { text }] } }] });

  beforeEach(() => {
    process.env.GEMINI_API_KEY = KEY;
    delete process.env.REVIEW_MODEL;
  });

  it("answers 503 without calling anything when the key is missing", async () => {
    delete process.env.GEMINI_API_KEY;
    respond({});
    const result = await runAiCodeReview(input);
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.equal(result.code, "missing_key");
    assert.match(result.error, /GEMINI_API_KEY/);
    assert.equal(calls.length, 0);
  });

  it("sends the key in a header (never the URL) with a JSON response schema and a timeout", async () => {
    respond(reply(JSON.stringify(validPayload())));
    const result = await runAiCodeReview(input);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.model, "gemini-2.5-flash");
    assert.equal(result.review.findings.length, 2);
    const [{ url, init }] = calls;
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    assert.equal(init.headers["x-goog-api-key"], KEY);
    assert.ok(init.signal instanceof AbortSignal);
    const body = JSON.parse(init.body);
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.equal(body.generationConfig.responseSchema.type, "OBJECT");
    assert.ok(body.contents[0].parts[0].text.includes("    1|+x"));
    assert.match(body.systemInstruction.parts[0].text, /untrusted/i);
  });

  it("uses REVIEW_MODEL, and refuses a value that could change the request path", async () => {
    process.env.REVIEW_MODEL = "gemini-3.5-flash-lite";
    respond(reply(JSON.stringify(validPayload())));
    assert.equal((await runAiCodeReview(input)).model, "gemini-3.5-flash-lite");
    assert.ok(calls[0].url.includes("/models/gemini-3.5-flash-lite:generateContent"));
    process.env.REVIEW_MODEL = "../x?key=1";
    respond({});
    const bad = await runAiCodeReview(input);
    assert.equal(bad.ok, false);
    assert.equal(calls.length, 0);
  });

  it("maps upstream failures without echoing the upstream body", async () => {
    const cases = [
      [{ error: { message: `leak ${KEY}` } }, 429, 429, "quota"],
      [{ error: { message: `leak ${KEY}` } }, 404, 502, "upstream"],
      [{ error: { message: `leak ${KEY}` } }, 500, 502, "upstream"],
      [reply("{", "MAX_TOKENS"), 200, 502, "invalid_response"],
      [reply("not json"), 200, 502, "invalid_response"],
      [{ promptFeedback: { blockReason: "SAFETY" } }, 200, 502, "invalid_response"],
    ];
    for (const [body, upstream, status, code] of cases) {
      respond(body, upstream);
      const result = await runAiCodeReview(input);
      assert.deepEqual([result.ok, result.status, result.code], [false, status, code], JSON.stringify(body));
      assert.ok(!result.error.includes(KEY), result.error);
    }
  });

  it("reports a timeout as 504", async () => {
    globalThis.fetch = async () => {
      throw new DOMException("timed out", "TimeoutError");
    };
    const result = await runAiCodeReview(input);
    assert.deepEqual([result.status, result.code], [504, "timeout"]);
  });
});

// ---------------------------------------------------------------- Phase 3: follow-up chat

const utf8Bytes = (text) => Buffer.byteLength(text, "utf8");
const msg = (n, role = n % 2 ? "assistant" : "user", text = `message ${n}`) => ({ id: `m${n}`, role, text, createdAt: `2026-11-27T10:00:${String(n % 60).padStart(2, "0")}.000Z` });

describe("buildChatContext", () => {
  it("includes the summary, changed files, findings and recent turns, but not the question", () => {
    const r = report("r", { truncatedFiles: ["src/big.ts"] });
    const context = buildChatContext(r, [msg(0, "user", "What is risky?"), msg(1, "assistant", "The auth check.")], "Why?");
    for (const needle of ["Adds a guard.", "src/a.ts", "Missing check", "No auth.", "high", "src/big.ts", "What is risky?", "The auth check."]) {
      assert.ok(context.includes(needle), `missing ${needle}\n${context}`);
    }
    assert.ok(!context.includes("Why?"), "the question is sent separately");
  });

  it("stays within 20 KB together with the question, whatever the input size", () => {
    const huge = "é".repeat(6000);
    const big = report("r", {
      summary: huge,
      walkthrough: Array.from({ length: 60 }, (_, i) => ({ file: `src/f${i}-${"x".repeat(250)}.ts`, group: "API", summary: huge })),
      findings: Array.from({ length: 40 }, (_, i) => ({ ...report("r").findings[0], id: `finding-${i}`, severity: i === 39 ? "critical" : "low", title: `Finding ${i}`, detail: huge, suggestedFix: huge })),
      truncatedFiles: Array.from({ length: 300 }, (_, i) => `src/cut-${i}.ts`),
    });
    const history = Array.from({ length: 20 }, (_, i) => msg(i, i % 2 ? "assistant" : "user", `${i === 19 ? "NEWEST " : ""}${huge}`));
    assert.ok(MAX_CHAT_CONTEXT_BYTES <= 20_000);
    for (const question of ["", "short", "ñ".repeat(1500)]) {
      const context = buildChatContext(big, history, question);
      assert.ok(utf8Bytes(context) + utf8Bytes(question) <= MAX_CHAT_CONTEXT_BYTES, `${utf8Bytes(context)} + ${utf8Bytes(question)}`);
      assert.ok(context.includes("Finding 39"), "the most severe finding is kept first");
      assert.ok(context.includes("NEWEST"), "the newest turn is kept before older ones");
      assert.match(context, /omitted/);
    }
  });

  it("works for a review with nothing but a summary", () => {
    const context = buildChatContext(report("r", { walkthrough: [], findings: [], sequence: [], includedFiles: [] }), [], "q");
    assert.ok(context.includes("Adds a guard.") && context.includes("No findings"), context);
  });
});

describe("review chat history (localStorage)", () => {
  const store = new Map();
  let previous;
  // Installed when this block runs (not while the file loads), so the earlier history tests keep their own fake.
  before(() => {
    previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    });
  });
  after(() => previous && Object.defineProperty(globalThis, "localStorage", previous));
  beforeEach(() => store.clear());

  it("appends to one review and keeps only the newest 20 messages", () => {
    saveReview("p1", report("a"));
    saveReview("p1", report("b"));
    for (let i = 0; i < 25; i++) appendReviewChat("p1", "a", msg(i));
    const [b, a] = loadReviews("p1");
    assert.equal(MAX_CHAT_MESSAGES, 20);
    assert.equal(a.chat.length, 20);
    assert.deepEqual([a.chat[0].id, a.chat.at(-1).id], ["m5", "m24"]);
    assert.equal(b.chat, undefined, "other reviews are untouched");
    const after = appendReviewChat("p1", "a", [msg(30), msg(31)]).find((r) => r.id === "a");
    assert.deepEqual(after.chat.slice(-2).map((m) => m.id), ["m30", "m31"]);
    assert.equal(after.chat.length, 20);
  });

  it("patchChat leaves its input alone", () => {
    const list = [report("a")];
    const next = patchChat(list, "a", [msg(1)]);
    assert.equal(list[0].chat, undefined);
    assert.equal(next[0].chat.length, 1);
  });

  it("keeps a review whose saved chat is damaged, dropping only the bad messages", () => {
    store.set("collab-workspace:code-reviews:p1", JSON.stringify([{ ...report("a"), chat: [null, { id: 1 }, { ...msg(1), role: "system" }, msg(2)] }, { ...report("b"), chat: "oops" }]));
    const saved = loadReviews("p1");
    assert.deepEqual(saved.map((r) => r.id), ["a", "b"]);
    assert.deepEqual(saved[0].chat.map((m) => m.id), ["m2"]);
    assert.deepEqual(saved[1].chat, []);
  });
});

describe("runAiReviewChat (Gemini, network faked)", () => {
  let calls;
  const respond = (body, status = 200) => {
    calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json(body, { status });
    };
  };
  const reply = (text, finishReason = "STOP") => ({ candidates: [{ finishReason, content: { parts: [{ text: "thinking", thought: true }, { text }] } }] });
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-key-not-real";
    delete process.env.REVIEW_MODEL;
  });

  it("answers 503 without a key, and calls nothing", async () => {
    delete process.env.GEMINI_API_KEY;
    respond({});
    const result = await runAiReviewChat({ context: "c", question: "q" });
    assert.deepEqual([result.ok, result.status, result.code], [false, 503, "missing_key"]);
    assert.equal(calls.length, 0);
  });

  it("sends context and question as plain text, key in a header, with a timeout", async () => {
    respond(reply("Here is why."));
    const result = await runAiReviewChat({ context: "CONTEXT TEXT", question: "QUESTION TEXT" });
    assert.deepEqual([result.ok, result.reply, result.model], [true, "Here is why.", "gemini-2.5-flash"]);
    const { url, init } = calls[0];
    assert.ok(url.endsWith("/models/gemini-2.5-flash:generateContent") && !url.includes("key="));
    assert.equal(init.headers["x-goog-api-key"], "test-key-not-real");
    assert.ok(init.signal instanceof AbortSignal);
    const body = JSON.parse(init.body);
    assert.equal(body.generationConfig?.responseSchema, undefined);
    const prompt = body.contents[0].parts[0].text;
    assert.ok(prompt.includes("CONTEXT TEXT") && prompt.includes("QUESTION TEXT"));
    assert.match(body.systemInstruction.parts[0].text, /untrusted/i);
  });

  it("keeps a reply that ran out of room, marked as cut off, and caps its length", async () => {
    respond(reply("partial answer", "MAX_TOKENS"));
    const cut = await runAiReviewChat({ context: "c", question: "q" });
    assert.ok(cut.ok && cut.reply.startsWith("partial answer") && /cut off/i.test(cut.reply), JSON.stringify(cut));
    respond(reply("x".repeat(20_000)));
    assert.ok((await runAiReviewChat({ context: "c", question: "q" })).reply.length <= 4100);
  });

  it("maps failures like the review call", async () => {
    for (const [body, upstream, status, code] of [
      [{}, 429, 429, "quota"],
      [{}, 500, 502, "upstream"],
      [reply(""), 200, 502, "invalid_response"],
      [reply("blocked", "SAFETY"), 200, 502, "invalid_response"],
      [{ promptFeedback: { blockReason: "SAFETY" } }, 200, 502, "invalid_response"],
    ]) {
      respond(body, upstream);
      const result = await runAiReviewChat({ context: "c", question: "q" });
      assert.deepEqual([result.ok, result.status, result.code], [false, status, code], JSON.stringify(body));
    }
    globalThis.fetch = async () => {
      throw new DOMException("timed out", "TimeoutError");
    };
    const timeout = await runAiReviewChat({ context: "c", question: "q" });
    assert.deepEqual([timeout.status, timeout.code], [504, "timeout"]);
    assert.match(timeout.error, /30 seconds/);
  });
});

// ---------------------------------------------------------------- Phase 4: cloud sync

const cloudModule = await import("../src/lib/cloud-code-reviews.ts");
const { mergeReviews, isMissingTableError, fetchCloudReviews, upsertCloudReview, deleteCloudReview, isCloudReviewsUnavailable, resetCloudReviewAvailability } = cloudModule;

const at = (minute) => `2026-11-27T10:${String(minute).padStart(2, "0")}:00.000Z`;
const saved = (id, over = {}) => report(id, { createdAt: at(0), ...over });
const withStatus = (r, status, over = {}) => ({ ...r, findings: r.findings.map((f, i) => (i === 0 ? { ...f, status, ...over } : f)) });

describe("mergeReviews", () => {
  it("keeps one copy per id, newest review first", () => {
    const local = [saved("a", { createdAt: at(1) }), saved("b", { createdAt: at(3) })];
    const cloud = [saved("b", { createdAt: at(3) }), saved("c", { createdAt: at(2) })];
    assert.deepEqual(mergeReviews(local, cloud).map((r) => r.id), ["b", "c", "a"]);
  });

  it("takes the more recently changed copy, whichever side it is on", () => {
    const base = saved("a");
    const resolvedLater = withStatus({ ...base, updatedAt: at(9) }, "resolved");
    const dismissedEarlier = withStatus({ ...base, updatedAt: at(5) }, "dismissed");
    assert.equal(mergeReviews([dismissedEarlier], [resolvedLater])[0].findings[0].status, "resolved");
    assert.equal(mergeReviews([resolvedLater], [dismissedEarlier])[0].findings[0].status, "resolved");
    assert.equal(mergeReviews([base], [withStatus({ ...base, updatedAt: at(1) }, "resolved")])[0].findings[0].status, "resolved", "a change beats an unchanged copy");
  });

  it("on a tie keeps the richer copy, never drops a linked work item, and joins both chat threads", () => {
    const base = saved("a");
    const linked = withStatus(base, "open", { workItemKey: "CW-60" });
    const chatted = { ...base, chat: [{ id: "m1", role: "user", text: "q", createdAt: at(2) }, { id: "m2", role: "assistant", text: "a", createdAt: at(3) }] };
    const newerWithoutLink = withStatus({ ...base, updatedAt: at(8), chat: [{ id: "m3", role: "user", text: "q2", createdAt: at(8) }] }, "resolved");
    assert.equal(mergeReviews([base], [chatted])[0].chat.length, 2, "richer wins a tie");
    const merged = mergeReviews([linked, ], [newerWithoutLink])[0];
    assert.equal(merged.findings[0].status, "resolved");
    assert.equal(merged.findings[0].workItemKey, "CW-60", "a link is never lost, so a second card cannot be created");
    assert.deepEqual(mergeReviews([chatted], [newerWithoutLink])[0].chat.map((m) => m.id), ["m1", "m2", "m3"]);
  });

  it("keeps at most 20 reviews, the newest", () => {
    const local = Array.from({ length: 15 }, (_, i) => saved(`l${i}`, { createdAt: at(i * 2) }));
    const cloud = Array.from({ length: 15 }, (_, i) => saved(`c${i}`, { createdAt: at(i * 2 + 1) }));
    const merged = mergeReviews(local, cloud);
    assert.equal(merged.length, 20);
    assert.equal(merged[0].id, "c14");
    assert.ok(!merged.some((r) => ["l0", "c0", "l4"].includes(r.id)));
  });

  it("drops a local review the cloud has seen before but no longer has (deleted on another device)", () => {
    const local = [saved("gone"), saved("new-here", { createdAt: at(5) })];
    const merged = mergeReviews(local, [saved("kept", { createdAt: at(1) })], new Set(["gone", "kept"]));
    assert.deepEqual(merged.map((r) => r.id), ["new-here", "kept"]);
  });

  it("does not change its inputs", () => {
    const local = [withStatus(saved("a"), "open", { workItemKey: "CW-1" })];
    const cloud = [withStatus({ ...saved("a"), updatedAt: at(9) }, "resolved")];
    const before = JSON.stringify([local, cloud]);
    mergeReviews(local, cloud);
    assert.equal(JSON.stringify([local, cloud]), before);
  });
});

describe("missing code_reviews table", () => {
  it("recognizes the missing-table answers, and nothing else", () => {
    for (const error of [
      { code: "42P01", message: 'relation "public.code_reviews" does not exist' },
      { code: "PGRST205", message: "Could not find the table 'public.code_reviews' in the schema cache" },
      { code: "PGRST204", message: "Could not find the 'report' column of 'code_reviews' in the schema cache" },
      { message: "relation code_reviews does not exist" },
    ]) {
      assert.equal(isMissingTableError(error), true, JSON.stringify(error));
    }
    for (const error of [null, undefined, { code: "42501", message: "new row violates row-level security policy" }, { code: "PGRST301", message: "JWT expired" }, { message: "Failed to fetch" }]) {
      assert.equal(isMissingTableError(error), false, JSON.stringify(error));
    }
  });

  // A stand-in for the Supabase query builder: every call is recorded and the chain resolves to `result()`.
  function fakeDb(result) {
    const calls = [];
    const builder = new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === "then") return (resolve, reject) => Promise.resolve(result()).then(resolve, reject);
          return (...args) => {
            calls.push([prop, ...args]);
            return builder;
          };
        },
      }
    );
    return { calls, db: { from: (table) => (calls.push(["from", table]), builder) } };
  }

  beforeEach(() => resetCloudReviewAvailability());

  it("stops calling the cloud for the session once the table is missing", async () => {
    const missing = fakeDb(() => ({ data: null, error: { code: "PGRST205", message: "Could not find the table 'public.code_reviews' in the schema cache" } }));
    await assert.rejects(fetchCloudReviews("uuid-1", missing.db), (err) => err instanceof cloudModule.CloudReviewsMissingError);
    assert.equal(isCloudReviewsUnavailable(), true);
    const later = fakeDb(() => ({ data: [], error: null }));
    await assert.rejects(upsertCloudReview("uuid-1", saved("a"), later.db), cloudModule.CloudReviewsMissingError);
    await assert.rejects(deleteCloudReview("uuid-1", "a", later.db), cloudModule.CloudReviewsMissingError);
    await assert.rejects(fetchCloudReviews("uuid-1", later.db), cloudModule.CloudReviewsMissingError);
    assert.equal(later.calls.length, 0, "no requests after the table was found missing");
  });

  it("treats other errors as ordinary failures and keeps trying", async () => {
    const rls = fakeDb(() => ({ data: null, error: { code: "42501", message: "permission denied" } }));
    await assert.rejects(upsertCloudReview("uuid-1", saved("a"), rls.db), (err) => !(err instanceof cloudModule.CloudReviewsMissingError) && /permission denied/.test(err.message));
    assert.equal(isCloudReviewsUnavailable(), false);
  });

  it("fetches the newest 20 for one project and ignores rows that are not valid reviews", async () => {
    const good = saved("a");
    const { db, calls } = fakeDb(() => ({
      data: [
        { id: "a", report: good, created_at: at(0) },
        { id: "b", report: { id: "b", summary: "missing fields" }, created_at: at(0) },
        { id: "c", report: saved("not-c"), created_at: at(0) },
        { id: "d", report: "text", created_at: at(0) },
      ],
      error: null,
    }));
    const reviews = await fetchCloudReviews("uuid-1", db);
    assert.deepEqual(reviews.map((r) => r.id), ["a"]);
    assert.deepEqual(calls.find((c) => c[0] === "eq"), ["eq", "project_id", "uuid-1"]);
    assert.deepEqual(calls.find((c) => c[0] === "limit"), ["limit", 20]);
  });

  it("upserts by project and review id", async () => {
    const { db, calls } = fakeDb(() => ({ data: null, error: null }));
    await upsertCloudReview("uuid-1", saved("a"), db);
    const [, row, options] = calls.find((c) => c[0] === "upsert");
    assert.deepEqual([row.id, row.project_id, row.report.id, row.created_at], ["a", "uuid-1", "a", at(0)]);
    assert.equal(options.onConflict, "project_id,id");
  });
});
