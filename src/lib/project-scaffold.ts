// Structure for new and re-analyzed projects: what /api/github-breakdown returns, and how it is applied locally
// without ever overwriting the user's own modules, cycles or metadata with nothing.
import { localDateIso } from "./checklist";
import { authHeaders } from "./client-auth";
import { createCycle, getCycles } from "./cycles";
import { createModule, getModules } from "./modules";
import type { ProjectRecord } from "./projects";

export type StarterModule = { name: string; description: string; icon: string };
// A length rather than dates: the browser knows the user's "today", and the server's answer may be edge-cached.
export type StarterCycle = { name: string; description: string; status: "active"; durationDays: number };

export type AnalyzedProject = {
  name: string;
  identifier: string;
  description: string;
  live_url: string;
  github_url: string;
  icon: string;
  functions: string[];
  frontend_stack: string;
  backend_stack: string;
  is_public?: boolean;
};

export type Breakdown =
  | {
      ok: true;
      project: AnalyzedProject;
      workItems: { title: string; priority: "low" | "medium" | "high" }[];
      suggestedModules?: StarterModule[];
      suggestedCycle?: StarterCycle;
    }
  | { ok: false; error: string };

// The optional token goes in the POST body (never a URL) for this one request; nothing stores it.
export async function requestBreakdown(url: string, token: string): Promise<Breakdown> {
  const res = await fetch("/api/github-breakdown", {
    method: "POST",
    headers: await authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ url, token: token.trim() || undefined }),
  });
  return (await res.json()) as Breakdown;
}

// Adds the starter modules only to a project with no modules, and the starter cycle only to one with no cycles
// (built-in and user-made ones both count). Work items are never touched.
export function scaffoldProject(
  projectId: string,
  starter: { modules?: StarterModule[]; cycle?: StarterCycle },
  lead: string
): { modules: number; cycle: boolean } {
  const modules = getModules(projectId).length === 0 ? (starter.modules ?? []) : [];
  for (const m of modules) createModule(projectId, { ...m, lead, ticketKeys: [] });

  const cycle = getCycles(projectId).length === 0 ? starter.cycle : undefined;
  if (cycle) {
    const start = new Date();
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + cycle.durationDays - 1);
    createCycle(projectId, { name: cycle.name, description: cycle.description, startDate: localDateIso(start), endDate: localDateIso(end) });
  }
  return { modules: modules.length, cycle: cycle !== undefined };
}

type Refreshable = Pick<ProjectRecord, "description" | "live_url" | "functions" | "frontend_stack" | "backend_stack" | "is_public">;

// What a re-analysis should change. A field GitHub reports nothing for keeps its current value (a README may be
// unreadable or simply not list features). A live URL that is already set is only replaced when asked: the one
// found may be a preview host from the README rather than the project's real domain.
export function analysisPatch(
  current: Refreshable,
  found: Pick<AnalyzedProject, "description" | "live_url" | "functions" | "frontend_stack" | "backend_stack" | "is_public">,
  replaceLiveUrl: boolean
): Partial<Refreshable> {
  const patch: Partial<Refreshable> = {};
  for (const key of ["description", "frontend_stack", "backend_stack"] as const) {
    if (found[key].trim() && found[key] !== current[key]) patch[key] = found[key];
  }
  if (found.functions.length > 0 && JSON.stringify(found.functions) !== JSON.stringify(current.functions)) patch.functions = found.functions;
  if (found.live_url && found.live_url !== current.live_url && (replaceLiveUrl || !current.live_url.trim())) patch.live_url = found.live_url;
  if (typeof found.is_public === "boolean" && found.is_public !== current.is_public) patch.is_public = found.is_public;
  return patch;
}
