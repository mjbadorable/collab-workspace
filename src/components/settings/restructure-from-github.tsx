"use client";

import { useState, type FormEvent } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { logActivity } from "@/lib/activity-log";
import { analysisPatch, requestBreakdown, scaffoldProject } from "@/lib/project-scaffold";
import type { ProjectRecord } from "@/lib/projects";
import { useProjects } from "@/lib/projects-context";

const FIELD_NAMES: Record<string, string> = {
  description: "description",
  live_url: "live URL",
  functions: "core functions",
  frontend_stack: "frontend stack",
  backend_stack: "backend stack",
  is_public: "visibility",
};

// Runs the GitHub breakdown again for a project that already exists. Metadata is saved through updateProject (so it
// reaches Supabase); starter modules and a cycle are only added where the project has none. Work items are not touched.
export default function RestructureFromGitHub({ project, onApplied }: { project: ProjectRecord; onApplied: () => void }) {
  const { updateProject } = useProjects();
  // For private repos. Lives in this component only, goes in the request body, and is cleared after a successful run.
  const [token, setToken] = useState("");
  const [replaceLiveUrl, setReplaceLiveUrl] = useState(false);
  const [addStructure, setAddStructure] = useState(true);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setRunning(true);
    setResult(null);
    try {
      const data = await requestBreakdown(project.github_url, token);
      if (!data.ok) return setResult({ ok: false, text: data.error });
      setToken("");

      const patch = analysisPatch(project, data.project, replaceLiveUrl);
      const changed = Object.keys(patch).map((key) => FIELD_NAMES[key] ?? key);
      if (changed.length > 0) {
        updateProject(project.id, patch);
        onApplied();
      }
      const added = addStructure
        ? scaffoldProject(project.id, { modules: data.suggestedModules, cycle: data.suggestedCycle }, project.lead ?? "")
        : { modules: 0, cycle: false };

      const parts = [changed.length > 0 ? `Updated ${changed.join(", ")}` : "Project details were already up to date"];
      if (patch.is_public !== undefined) parts.push(`now ${patch.is_public ? "Public" : "Private"}`);
      if (added.modules > 0) parts.push(`added ${added.modules} starter modules`);
      if (added.cycle) parts.push("added Cycle 1");
      const summary = `${parts.join(" · ")}.`;
      logActivity({ kind: "project", title: "Re-analyzed from GitHub", detail: `${project.identifier}: ${summary}` });
      setResult({ ok: true, text: summary });
    } catch {
      setResult({ ok: false, text: "Could not analyze that repository. Check your connection and try again." });
    } finally {
      setRunning(false);
    }
  };

  return (
    <form onSubmit={run} className="max-w-lg space-y-3 rounded-xl border border-neutral-200 bg-white p-4 shadow-xs">
      <div>
        <h3 className="text-sm font-semibold">Re-analyze &amp; Structure from GitHub</h3>
        <p className="mt-1 text-sm text-neutral-500">
          Saves the description, core functions, stacks and visibility that GitHub reports. Nothing is replaced with an empty value, and work items are
          not changed. Unsaved edits in the form above are discarded if anything updates.
        </p>
      </div>
      <div>
        <label htmlFor="ps-gh-token" className="mb-1 block text-xs font-medium text-neutral-600">
          GitHub token <span className="font-normal text-neutral-400">(private repos only · used once, never saved)</span>
        </label>
        <input
          id="ps-gh-token"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="ghp_… or github_pat_…"
          className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
        />
      </div>
      <div className="space-y-1.5 text-xs text-neutral-600">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={addStructure} onChange={(e) => setAddStructure(e.target.checked)} className="accent-red-600" />
          Add starter modules and Cycle 1 if the project has none
        </label>
        {project.live_url && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={replaceLiveUrl} onChange={(e) => setReplaceLiveUrl(e.target.checked)} className="accent-red-600" />
            Also replace the live URL if GitHub reports a different one
          </label>
        )}
      </div>
      <button
        type="submit"
        disabled={running}
        className="flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
      >
        {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
        {running ? "Analyzing…" : "Re-analyze & Structure"}
      </button>
      {result && (
        <p
          role={result.ok ? "status" : "alert"}
          className={`rounded-md px-2.5 py-1.5 text-sm ${result.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}
        >
          {result.text}
        </p>
      )}
    </form>
  );
}
