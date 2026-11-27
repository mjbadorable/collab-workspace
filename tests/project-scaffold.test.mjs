import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { getCycles } from "../src/lib/cycles.ts";
import { createModule, getModules } from "../src/lib/modules.ts";
import { analysisPatch, scaffoldProject } from "../src/lib/project-scaffold.ts";

let store;
beforeEach(() => {
  store = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
});

const suggestions = {
  modules: [
    { name: "Frontend & UI", description: "Screens.", icon: "🎨" },
    { name: "Backend & Data", description: "Data.", icon: "🗄️" },
  ],
  cycle: { name: "Cycle 1: Core Build & Verification", description: "Starter.", status: "active", durationDays: 14 },
};

test("an empty project gets the starter modules and one active two-week cycle", () => {
  const added = scaffoldProject("veritas", suggestions, "Marvin");
  assert.deepEqual(added, { modules: 2, cycle: true });
  assert.deepEqual(getModules("veritas").map((m) => [m.name, m.lead, m.ticketKeys.length]), [["Frontend & UI", "Marvin", 0], ["Backend & Data", "Marvin", 0]]);
  const [cycle, ...rest] = getCycles("veritas");
  assert.equal(rest.length, 0);
  assert.equal(cycle.status, "active");
  assert.equal((Date.parse(cycle.endDate) - Date.parse(cycle.startDate)) / 86_400_000, 13);
});

test("running it again adds nothing", () => {
  scaffoldProject("veritas", suggestions, "Marvin");
  assert.deepEqual(scaffoldProject("veritas", suggestions, "Marvin"), { modules: 0, cycle: false });
  assert.equal(getModules("veritas").length, 2);
  assert.equal(getCycles("veritas").length, 1);
});

test("existing modules are kept untouched while a missing cycle is still added", () => {
  createModule("veritas", { name: "Mine", description: "", icon: "", lead: "", ticketKeys: ["VER-1"] });
  assert.deepEqual(scaffoldProject("veritas", suggestions, ""), { modules: 0, cycle: true });
  assert.deepEqual(getModules("veritas").map((m) => m.name), ["Mine"]);
});

test("built-in modules and cycles of seeded projects are never replaced; work items are never touched", () => {
  const before = { modules: getModules("collab-workspace"), cycles: getCycles("collab-workspace") };
  assert.deepEqual(scaffoldProject("collab-workspace", suggestions, ""), { modules: 0, cycle: false });
  assert.deepEqual({ modules: getModules("collab-workspace"), cycles: getCycles("collab-workspace") }, before);
  assert.ok([...store.keys()].every((k) => !k.includes("work-items")));
});

const current = {
  description: "My words",
  live_url: "https://www.example.com",
  functions: ["A"],
  frontend_stack: "React 19",
  backend_stack: "Convex",
  is_public: true,
};
const empty = { description: "", live_url: "", functions: [], frontend_stack: "", backend_stack: "" };

test("re-analysis never blanks a field when GitHub reports nothing", () => {
  assert.deepEqual(analysisPatch(current, empty, true), {});
});

test("re-analysis refreshes changed fields and keeps a set live URL unless asked to replace it", () => {
  const found = { description: "New", live_url: "https://demo.vercel.app", functions: ["A", "B"], frontend_stack: "React 19", backend_stack: "Convex, Zod", is_public: false };
  assert.deepEqual(analysisPatch(current, found, false), { description: "New", functions: ["A", "B"], backend_stack: "Convex, Zod", is_public: false });
  assert.equal(analysisPatch(current, found, true).live_url, "https://demo.vercel.app");
  assert.equal(analysisPatch({ ...current, live_url: "" }, found, false).live_url, "https://demo.vercel.app");
});
