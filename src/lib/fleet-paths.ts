import path from "node:path";

// Repos cloned side by side with this one (C:/Users/<me>/Work/).
const work = (folder: string) => path.resolve(process.cwd(), "..", folder);

const VERITAS = [work("omr-grade-engine")];
const GOLDS_GYM = [work("goldsgym-iloilo-website")];

// The developer's fleet: project id -> folders it may live in on this machine, most likely first.
// Only these ids are ever resolved, so ?project= can never point the server at an arbitrary directory.
// The null prototype keeps ids like "constructor" from resolving to anything.
export const FLEET_PATHS: Record<string, string[]> = Object.assign(Object.create(null) as Record<string, string[]>, {
  "collab-workspace": [process.cwd()],
  "exam-reviewer-app": [
    work("exam-reviewer-app"),
    "C:/Users/MarvinJhayAdorable/Projects/exam-reviewer-app",
    path.resolve(process.cwd(), "..", "Projects", "exam-reviewer-app"),
  ],
  "mastersoft-grade-encoding-assistant": [
    work("Mastersoft-Grade-Encoding-Assistant-main"),
    "C:/Users/MarvinJhayAdorable/Mastersoft-Grade-Encoding-Assistant-repo",
    work("Mastersoft-Grade-Encoding-Assistant-repo"),
    "C:/Users/MarvinJhayAdorable/Projects/Mastersoft-Grade-Encoding-Assistant-main",
  ],
  // An imported project's id is the slug of its display name, which is not always the repo's folder name.
  veritas: VERITAS,
  "omr-grade-engine": VERITAS,
  "gold-s-gym-iloilo-website": GOLDS_GYM,
  "golds-gym-iloilo-website": GOLDS_GYM,
  "goldsgym-iloilo-website": GOLDS_GYM,
  "edtech-budget-monitoring-system": [work("EDTECH-budget-monitoring-system")],
  "website-portfolio": [work("website-portfolio")],
  "edtech-tools": [work("edtech-tools")],
});

// The repos on the Home dashboard's "All Fleet" monitor. It polls git for each of these every 10 seconds, so it
// stays a short explicit list: the aliases above would otherwise be polled too (several of them the same folder).
export const DASHBOARD_FLEET_IDS = ["collab-workspace", "exam-reviewer-app", "mastersoft-grade-encoding-assistant"];

// The folder to browse: the first candidate that is a git checkout, else the first that exists. This keeps the
// source inspector on the same folder as git status/diff/push when a plain (non-git) copy is listed earlier.
export function pickProjectRoot(
  candidates: string[],
  isDirectory: (dir: string) => boolean,
  isCheckout: (dir: string) => boolean
): string | null {
  const present = candidates.filter(isDirectory);
  return present.find(isCheckout) ?? present[0] ?? null;
}

// Reading the working tree only makes sense on the machine it lives on. A Vercel deployment answers
// { isLocal: false } and the UI shows a cloud badge instead.
export function isLocalhost(host: string | null): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "::1" || name.endsWith(".localhost");
}
