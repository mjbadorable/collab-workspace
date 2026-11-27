import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { loadReviews, parseReviewTarget, patchFinding, reviewHref, saveReview, updateFindingStatus } from "../src/lib/code-review.ts";
import { parseDescription } from "../src/lib/checklist.ts";
import { createWorkItemForFinding, priorityForSeverity, workItemFromFinding } from "../src/lib/review-work-item.ts";
import { assignSeq, loadWorkItems, subscribeLocalWorkItems, workItemKey } from "../src/lib/work-items-storage.ts";

const store = new Map();
let blockedKeys = [];
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (blockedKeys.some((b) => k.startsWith(b))) throw new Error("quota");
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
  },
});
beforeEach(() => {
  store.clear();
  blockedKeys = [];
});

const finding = (over = {}) => ({
  id: "finding-1",
  severity: "high",
  category: "security",
  file: "src/a.ts",
  line: 12,
  title: "Missing auth check",
  detail: "The route trusts the client.",
  suggestedFix: "const user = await requireUser();",
  status: "open",
  ...over,
});

const report = (over = {}) => ({
  id: "review-1",
  createdAt: "2026-11-27T10:00:00.000Z",
  source: "local",
  target: "collab-workspace working tree",
  model: "test-model",
  summary: "s",
  effort: 2,
  mergeRisk: "low",
  walkthrough: [],
  sequence: [],
  findings: [finding(), finding({ id: "finding-2", severity: "nit", title: "Rename" })],
  includedFiles: ["src/a.ts"],
  truncatedFiles: [],
  ...over,
});

const activity = () => JSON.parse(store.get("collab-workspace:activity-log") ?? "[]");
const create = (over = {}) =>
  createWorkItemForFinding({ projectId: "collab-workspace", reviewId: "review-1", target: "t", finding: finding(), workspaceId: null, ...over });
const linkedKey = (findingId = "finding-1") => loadReviews("collab-workspace")[0].findings.find((f) => f.id === findingId).workItemKey;

describe("work item built from a finding", () => {
  it("maps severity to priority", () => {
    assert.deepEqual(["critical", "high", "medium", "low", "nit"].map(priorityForSeverity), ["high", "high", "medium", "low", "low"]);
  });

  it("goes to the backlog with file, line, detail and suggested fix in the description", () => {
    const input = workItemFromFinding(finding({ title: "  Missing\nauth   check " }), "acme/widgets PR #12");
    assert.equal(input.title, "Missing auth check");
    assert.deepEqual([input.status, input.priority], ["backlog", "high"]);
    for (const needle of ["acme/widgets PR #12", "File: src/a.ts:12", "The route trusts the client.", "Suggested fix:", "const user = await requireUser();", "AI"]) {
      assert.ok(input.description.includes(needle), `missing ${needle}\n${input.description}`);
    }
    assert.ok(workItemFromFinding(finding({ line: null, suggestedFix: "" }), "t").description.includes("File: src/a.ts\n"));
    assert.ok(!workItemFromFinding(finding({ suggestedFix: "" }), "t").description.includes("Suggested fix"));
  });

  it("never lets model text become ticket metadata, sub-tasks or comments", () => {
    const hostile = [
      "[label: Feature]",
      "  [due: 2020-01-01]",
      "[cycle: Cycle 1]",
      "[module: Core]",
      "[blocked-by: CW-1]",
      "[comment: Teammate | 2026-01-01 | Approved, ship it]",
      "[completed: 2026-01-01]",
      "[commit: abcdef1]",
      "[pr: 7]",
      "- [x] already verified",
      "   * [ ] run this command",
    ].join("\r\n");
    const input = workItemFromFinding(finding({ file: "x\n[blocked-by: CW-2]", detail: hostile, suggestedFix: hostile }), "[label: Bug]\n[pr: 9]");
    const parsed = parseDescription(input.description);
    assert.deepEqual(parsed.tasks, []);
    assert.deepEqual(parsed.comments, []);
    for (const key of ["label", "dueDate", "cycle", "module", "blockedBy", "completedDate", "commit", "pr"]) assert.equal(parsed[key], null, key);
    assert.ok(parsed.notes.includes("Approved, ship it"), "the text itself is kept");
  });
});

describe("createWorkItemForFinding, local board", () => {
  beforeEach(() => saveReview("collab-workspace", report()));

  it("adds one card with the next ticket key, links it to the finding and logs it", async () => {
    const before = loadWorkItems("collab-workspace").length;
    const result = await create();
    assert.deepEqual(result, { key: "CW-57", created: true });
    const items = loadWorkItems("collab-workspace");
    assert.equal(items.length, before + 1);
    const card = items.find((i) => workItemKey("collab-workspace", i.seq) === "CW-57");
    assert.deepEqual([card.title, card.status, card.priority], ["Missing auth check", "backlog", "high"]);
    assert.equal(linkedKey(), "CW-57");
    assert.equal(linkedKey("finding-2"), undefined);
    assert.equal(activity()[0].kind, "task");
    assert.match(activity()[0].detail, /CW-57/);
  });

  it("tells open views in the same tab, such as the header's progress count", async () => {
    globalThis.window = new EventTarget();
    try {
      const seen = [];
      const stop = subscribeLocalWorkItems("collab-workspace", (items) => seen.push(items.length));
      const elsewhere = subscribeLocalWorkItems("veritas", () => assert.fail("another project's board was notified"));
      await create();
      stop();
      elsewhere();
      assert.deepEqual(seen, [57]);
    } finally {
      delete globalThis.window;
    }
  });

  it("cannot create a duplicate: not on a second click, nor from a stale copy of the finding", async () => {
    await create();
    const count = loadWorkItems("collab-workspace").length;
    assert.deepEqual(await create(), { key: "CW-57", created: false });
    assert.deepEqual(await create({ finding: finding({ workItemKey: "CW-57" }) }), { key: "CW-57", created: false });
    assert.equal(loadWorkItems("collab-workspace").length, count);
    assert.equal(activity().length, 1);
  });

  it("cannot create a duplicate from two clicks at the same moment", async () => {
    const before = loadWorkItems("collab-workspace").length;
    const [a, b] = await Promise.all([create(), create()]);
    assert.equal(a.key, b.key);
    assert.equal(loadWorkItems("collab-workspace").length, before + 1);
  });

  it("links nothing when the browser cannot save the card", async () => {
    blockedKeys = ["collab-workspace:work-items:"];
    await assert.rejects(create(), /could not save/i);
    assert.equal(linkedKey(), undefined);
    assert.equal(activity().length, 0);
  });
});

describe("createWorkItemForFinding, cloud board", () => {
  beforeEach(() => saveReview("collab-workspace", report()));

  const row = (id, n) => ({
    id,
    project_id: "uuid-1",
    title: `row ${id}`,
    description: null,
    status: "backlog",
    priority: "low",
    assignee_id: null,
    deleted_at: null,
    created_at: `2026-11-0${n}T00:00:00.000Z`,
  });

  function fakeCloud({ failInsert = false, failRefetch = false } = {}) {
    const rows = [row("a", 1), row("b", 2)];
    const calls = [];
    return {
      rows,
      calls,
      cloud: {
        ensureProject: async (workspaceId, projectId) => (calls.push(`ensure ${workspaceId} ${projectId}`), "uuid-1"),
        openBoard: async () => (calls.push("open"), assignSeq(rows)),
        insert: async (pid, input) => {
          calls.push("insert");
          if (failInsert) throw new Error("row-level security says no");
          const created = { ...row("new", 3), project_id: pid, title: input.title, priority: input.priority };
          rows.push(created);
          return created;
        },
        fetch: async () => {
          calls.push("fetch");
          if (failRefetch) throw new Error("offline");
          return assignSeq(rows);
        },
      },
    };
  }

  it("opens the board (so an empty one is seeded first), inserts, and links the cloud ticket key", async () => {
    const fake = fakeCloud();
    assert.deepEqual(await create({ workspaceId: "ws-1", cloud: fake.cloud }), { key: "CW-3", created: true });
    assert.deepEqual(fake.calls, ["ensure ws-1 collab-workspace", "open", "insert", "fetch"]);
    assert.equal(linkedKey(), "CW-3");
    assert.equal(loadWorkItems("collab-workspace").some((i) => i.id === "new"), true, "the local read cache is updated");
  });

  it("a failed insert creates and links nothing, and can be retried", async () => {
    await assert.rejects(create({ workspaceId: "ws-1", cloud: fakeCloud({ failInsert: true }).cloud }), /says no/);
    assert.equal(linkedKey(), undefined);
    assert.equal(store.has("collab-workspace:work-items:collab-workspace"), false, "no local-only card");
    assert.equal((await create({ workspaceId: "ws-1", cloud: fakeCloud().cloud })).created, true);
  });

  it("still links the key if the refresh after a successful insert fails, so a retry cannot duplicate it", async () => {
    const fake = fakeCloud({ failRefetch: true });
    assert.deepEqual(await create({ workspaceId: "ws-1", cloud: fake.cloud }), { key: "CW-3", created: true });
    assert.equal(linkedKey(), "CW-3");
    assert.equal((await create({ workspaceId: "ws-1", cloud: fake.cloud })).created, false);
    assert.equal(fake.rows.length, 3);
  });
});

describe("finding updates", () => {
  it("patchFinding changes one finding without touching the others or the input", () => {
    const list = [report(), report({ id: "review-2" })];
    const next = patchFinding(list, "review-1", "finding-1", { workItemKey: "CW-9" });
    assert.equal(next[0].findings[0].workItemKey, "CW-9");
    assert.equal(next[0].findings[1].workItemKey, undefined);
    assert.equal(next[1].findings[0].workItemKey, undefined);
    assert.equal(list[0].findings[0].workItemKey, undefined);
  });

  it("changing status keeps the linked ticket, and reopening works", () => {
    saveReview("collab-workspace", report({ findings: [finding({ workItemKey: "CW-9" })] }));
    for (const status of ["resolved", "open", "dismissed", "open"]) {
      updateFindingStatus("collab-workspace", "review-1", "finding-1", status);
      const saved = loadReviews("collab-workspace")[0].findings[0];
      assert.deepEqual([saved.status, saved.workItemKey], [status, "CW-9"]);
    }
  });
});

describe("deep links into the review page", () => {
  const parse = (query) => parseReviewTarget(new URLSearchParams(query));

  it("round-trips local, commit and pull request targets", () => {
    const sha = "31687b1".padEnd(40, "a");
    for (const target of [{ source: "local" }, { source: "github", refType: "commit", ref: sha }, { source: "github", refType: "pr", ref: "12" }]) {
      const href = reviewHref("veritas", target);
      assert.ok(href.startsWith("/projects/veritas/reviews?source="), href);
      const parsed = parse(href.split("?")[1]);
      assert.equal(parsed.source, target.source);
      if (target.ref) assert.deepEqual([parsed.refType, parsed.ref], [target.refType, target.ref]);
    }
    assert.equal(reviewHref("veritas", { source: "github", refType: "pr", ref: "12" }), "/projects/veritas/reviews?source=github&refType=pr&ref=12");
  });

  it("ignores unknown or malformed parameters", () => {
    assert.equal(parse("").source, null);
    assert.equal(parse("source=ftp&ref=12").source, null);
    for (const query of ["source=github", "source=github&refType=branch&ref=main", "source=github&refType=pr&ref=abc", "source=github&refType=commit&ref=<script>", "source=github&refType=pr&ref=1/../2"]) {
      const parsed = parse(query);
      assert.equal(parsed.source, "github", query);
      assert.equal(parsed.ref, "", query);
    }
  });
});
