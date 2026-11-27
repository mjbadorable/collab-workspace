import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import * as fleet from "../src/lib/fleet-paths.ts";

const sibling = (folder) => path.resolve(process.cwd(), "..", folder);

test("consolidated Work/ repos resolve for both repo slugs and display-name slugs", () => {
  const expected = {
    veritas: "omr-grade-engine",
    "omr-grade-engine": "omr-grade-engine",
    "gold-s-gym-iloilo-website": "goldsgym-iloilo-website",
    "golds-gym-iloilo-website": "goldsgym-iloilo-website",
    "goldsgym-iloilo-website": "goldsgym-iloilo-website",
    "edtech-budget-monitoring-system": "EDTECH-budget-monitoring-system",
    "website-portfolio": "website-portfolio",
    "edtech-tools": "edtech-tools",
  };
  for (const [id, folder] of Object.entries(expected)) {
    assert.deepEqual(fleet.FLEET_PATHS[id], [sibling(folder)], id);
  }
});

test("exam reviewer and grade assistant check Work/ first", () => {
  assert.equal(fleet.FLEET_PATHS["exam-reviewer-app"][0], sibling("exam-reviewer-app"));
  assert.equal(fleet.FLEET_PATHS["mastersoft-grade-encoding-assistant"][0], sibling("Mastersoft-Grade-Encoding-Assistant-main"));
});

test("strict allowlist: unknown ids, paths and prototype keys resolve to nothing", () => {
  for (const id of ["nope", "../..", "C:/Windows", "constructor", "__proto__", "toString"]) {
    assert.equal(fleet.FLEET_PATHS[id], undefined, id);
  }
});

test("the all-fleet poll stays at the three dashboard repos (aliases add no git work)", () => {
  assert.deepEqual(fleet.DASHBOARD_FLEET_IDS, ["collab-workspace", "exam-reviewer-app", "mastersoft-grade-encoding-assistant"]);
});

test("the source inspector prefers a git checkout over an earlier plain copy", () => {
  const dirs = new Set(["plain-copy", "clone"]);
  const isDir = (p) => dirs.has(p);
  assert.equal(fleet.pickProjectRoot(["plain-copy", "clone"], isDir, (p) => p === "clone"), "clone");
  assert.equal(fleet.pickProjectRoot(["plain-copy"], isDir, () => false), "plain-copy");
  assert.equal(fleet.pickProjectRoot(["missing"], isDir, () => true), null);
});
