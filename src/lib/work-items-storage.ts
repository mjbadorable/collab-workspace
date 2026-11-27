import type { WorkItem } from "./database.types";
import { mockUser } from "./mock-data";
import { getProjects } from "./projects";
import { supabase } from "./supabase";

export type WorkItemStatus = WorkItem["status"];
export type WorkItemPriority = WorkItem["priority"];

// Matches the work_items table, plus a per-project sequence number for ERA-1 style keys
// (the schema has no sequence column yet).
export type StoredWorkItem = WorkItem & { seq: number };

export type NewWorkItemInput = {
  title: string;
  description: string;
  status: WorkItemStatus;
  priority: WorkItemPriority;
  assignee_id?: string | null;
};

const storageKey = (projectId: string) => `collab-workspace:work-items:${projectId}`;

export function projectIdentifier(projectId: string): string {
  const known = getProjects().find((p) => p.id === projectId)?.identifier;
  return known ?? (projectId.replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase() || "WI");
}

export function workItemKey(projectId: string, seq: number): string {
  return `${projectIdentifier(projectId)}-${seq}`;
}

export function seedItems(projectId: string): StoredWorkItem[] {
  const seed = (
    seq: number,
    title: string,
    status: WorkItemStatus,
    priority: WorkItemPriority,
    assignee_id: string | null
  ): StoredWorkItem => ({
    id: `seed-${projectId}-${seq}`,
    seq,
    project_id: projectId,
    title,
    description: null,
    status,
    priority,
    assignee_id,
    deleted_at: null,
    // One day apart from Oct 21, so the CW-n order matches created_at (and the cloud numbering).
    created_at: `${new Date(Date.UTC(2026, 9, 20 + seq)).toISOString().slice(0, 10)}T09:00:00.000Z`,
  });

  if (projectId === "collab-workspace") {
    return [
      seed(1, "Real-time Supabase Realtime channel listener for multi-user Kanban sync", "done", "high", mockUser.id),
      seed(2, "Automated GitHub commit and pull request activity widget in project overview", "done", "medium", mockUser.id),
      seed(3, "Workspace-level member role permissions (Admin vs Member granular gates)", "done", "medium", mockUser.id),
      seed(4, "Export project telemetry and architecture blueprint as printable PDF report", "done", "low", mockUser.id),
      seed(5, "Plug & Play GitHub repo breakdown and auto-task generation", "done", "high", mockUser.id),
      seed(6, "Command Palette (Ctrl+K / Cmd+K) for instant project, ticket, and diagram navigation", "done", "high", mockUser.id),
      seed(7, "Automated Uptime History Sparkline & Webhook Alerts (Discord/Slack) on health check failure", "done", "high", mockUser.id),
      seed(8, "GitHub PR & Deployment Environment Statuses (Vercel preview links) in Commit Stream", "done", "medium", mockUser.id),
      seed(9, "Kanban Keyboard Shortcuts, Due Dates, and Sub-task Checklists on Work Items", "done", "medium", mockUser.id),
      seed(10, "Cross-Project Portfolio Command Center on the Home Dashboard", "done", "high", mockUser.id),
      seed(11, "Inline Kanban Sub-tasks, Color-Coded Type Labels, and Target Due Dates", "done", "medium", mockUser.id),
      seed(12, "Discord/Slack Webhook Alerts and In-App Activity Feed Bell", "done", "high", mockUser.id),
      seed(13, "Interactive Architecture & Flowchart Node Inspector with Runbook Notes", "done", "medium", mockUser.id),
      seed(14, "Project Analytics & Velocity Dashboard with pure-SVG charts", "done", "medium", mockUser.id),
      seed(15, "Dark Mode Theme Switcher: Poké-Center Light vs. Silph Co. Dark", "done", "low", mockUser.id),
      seed(16, "Sprint Cycles & Iteration Planner (/projects/[id]/cycles)", "done", "high", mockUser.id),
      seed(17, "Functional Feature Epics & Architecture Modules (/projects/[id]/modules)", "done", "high", mockUser.id),
      seed(18, "Live Project Scratchpad & Realtime Team Room dock", "done", "medium", mockUser.id),
      seed(19, "1-Click CSV & JSON Bulk Import and Export on Work Items", "done", "medium", mockUser.id),
      seed(20, "Git Commit Linking & PR Direct Resolver on Work Items", "done", "medium", mockUser.id),
      seed(21, "Cloud-to-Local read-through sync for Home Portfolio and Command Palette", "done", "high", mockUser.id),
      seed(22, "Sprint Burndown Chart with automated completion timestamps on Cycles", "done", "high", mockUser.id),
      seed(23, "Interactive Flowchart Step Editor for custom user, system, and backend flows", "done", "medium", mockUser.id),
      seed(24, "Kanto Gym Badge Case & Engineering XP gamification system", "done", "low", mockUser.id),
      seed(25, "1-Click Full Workspace Snapshot Backup and Restore (.json)", "done", "medium", mockUser.id),
      seed(26, "Pomodoro Focus Timer dock linked to active Kanban work items", "done", "medium", mockUser.id),
      seed(27, "Interactive System Architecture Layer Editor (/projects/[id]/architecture)", "done", "medium", mockUser.id),
      seed(28, "Release Changelog & Semantic Version Tag Generator with Markdown export", "done", "medium", mockUser.id),
      seed(29, "Ticket Blocker Dependencies (⛔ Blocked by) and in-ticket comment logs", "done", "medium", mockUser.id),
      seed(30, "Pokédex Dossier 5-axis technical radar and fleet technology matrix", "done", "medium", mockUser.id),
      seed(31, "Daily Standup & Executive Digest Generator on Home Dashboard", "done", "medium", mockUser.id),
      seed(32, "Global Keyboard Shortcut Cheat-sheet (?) and milestone celebration burst", "done", "low", mockUser.id),
      seed(33, "Two-row sidebar trainer footer so the display name and role badge are never cramped", "done", "medium", mockUser.id),
      seed(34, "Collapsible Workspace Roadmap grid showing the six newest milestones", "done", "low", mockUser.id),
      seed(35, "Collapsible desktop sidebar toggle for full-width boards and diagrams", "done", "low", mockUser.id),
      seed(36, "Label and Cycle filter dropdowns on the Work Items toolbar", "done", "medium", mockUser.id),
      seed(37, "Priority, Assignee and Blocked-only filters with sort order on the Work Items toolbar", "done", "medium", mockUser.id),
      seed(38, "60-second health heartbeat with re-check button and latency telemetry popover", "done", "high", mockUser.id),
      seed(39, "1-click Assign Tickets pickers on Cycle and Module cards", "done", "medium", mockUser.id),
      seed(40, "Deep-dive engineering analytics: 14-day velocity, cycle and module progress, hygiene scorecard", "done", "medium", mockUser.id),
      seed(41, "Live local dev & git push monitor with unpushed-commit banner and 1-click push command", "done", "high", mockUser.id),
      seed(42, "Cloud Device Handoff & Memory Vault for office-PC to laptop session transfer", "done", "high", mockUser.id),
      seed(43, "Fleet multi-repo local dev & git monitor across collab-workspace, exam-reviewer-app and the grade assistant", "done", "high", mockUser.id),
      seed(44, "1-click shareable transfer link and auto-receive URL handler for Device Handoff", "done", "medium", mockUser.id),
      seed(45, "PWA manifest and real-time offline/online connectivity sentinel banner", "done", "medium", mockUser.id),
      seed(46, "Durable Supabase Device Handoff Table with automatic in-memory fallback for cold starts", "done", "high", mockUser.id),
      seed(47, "Vercel Edge Caching & API Rate-Limit Armor for GitHub and health telemetry", "done", "medium", mockUser.id),
      seed(48, "Dual Environment Switcher: Production vs Staging/Testing mode with localStorage persistence", "done", "high", mockUser.id),
      seed(49, "Read-only Local Source Code Inspector with sandboxed file tree and code viewer", "done", "high", mockUser.id),
      seed(50, "System Runtime Error Sentinel & Diagnostics Debugger Dock with 1-click Copy Diagnostic", "done", "high", mockUser.id),
      seed(51, "Pre-Deployment Verification Gate & Inspection Scorecard with copyable release checklist", "done", "high", mockUser.id),
      seed(52, "Live Git Diff & Staged Changes Viewer in Source Code Inspector", "done", "high", mockUser.id),
      seed(53, "Staging Feature Verification & Automated Smoke Test Harness", "done", "high", mockUser.id),
      seed(54, "Pre-Deployment Gate & Debugger Webhook Dispatcher for Discord and Slack", "done", "high", mockUser.id),
      seed(55, "Movable Projects & Dynamic Fleet Reordering with Drag-and-Drop and Pin to Top", "done", "high", mockUser.id),
      seed(56, "Sandboxed Local Git Action Executor with 1-Click Push and Remote Fetch", "done", "high", mockUser.id),
    ];
  }

  if (projectId === "mastersoft-grade-encoding-assistant") {
    return [
      seed(1, "Per-Class Undo / Redo change history and rollback stack (TC-029)", "done", "high", mockUser.id),
      seed(2, "Cross-class overview and readiness dashboard across sections (TC-032)", "in_progress", "high", mockUser.id),
      seed(3, "74.5–74.9 passing boundary warning badge and verification check (TC-009)", "backlog", "medium", mockUser.id),
      seed(4, "Custom CO point splits in column outcome builder (OBE engine)", "backlog", "medium", null),
      seed(5, "Offline PWA service worker with IndexedDB sync", "done", "high", mockUser.id),
      seed(6, "Double-rounding simulation & step transmutation table", "done", "high", mockUser.id),
      seed(7, "Excel and Mastersoft upload template parser", "done", "medium", null),
      seed(8, "OBE attainment engine with BigInt fractions and VPAA export", "done", "high", mockUser.id),
    ];
  }

  if (projectId !== "exam-reviewer-app") return [];

  return [
    seed(1, "Build split-screen PDF viewer with interactive bubble sheet", "in_progress", "high", mockUser.id),
    seed(2, "Design IndexedDB schema for offline exam papers", "done", "medium", mockUser.id),
    seed(3, "Implement ITPEC FE/IP exam timer and scoring heuristics", "backlog", "high", null),
    seed(4, "Create mock exam selection dashboard", "backlog", "medium", null),
  ];
}

const NEXTGEN_FLAG = "collab-workspace:cw-nextgen-seeded-v18";

// Earlier wordings of seed titles, so a board that already holds the old title is not given a duplicate.
export const SEED_TITLE_ALIASES: Record<string, string[]> = {
  "Interactive System Architecture Layer Editor (/projects/[id]/architecture)": ["Interactive System Architecture Layer Editor"],
  "Release Changelog & Semantic Version Tag Generator with Markdown export": ["Release Changelog & Semantic Version Tag Generator"],
  "Ticket Blocker Dependencies (⛔ Blocked by) and in-ticket comment logs": ["Ticket Blocker Dependencies and In-Ticket Comment Thread"],
};

// The seed title an item's title stands for (itself, or the current wording of an older one), else null.
export function canonicalSeedTitle(title: string, seedTitles: Set<string>): string | null {
  if (seedTitles.has(title)) return title;
  return Object.entries(SEED_TITLE_ALIASES).find(([, old]) => old.includes(title))?.[0] ?? null;
}

// One-time upgrade of a board saved before CW-1..CW-32 were all shipped. Seed items are matched by title: one that
// exists is marked done (and renamed if it has an older wording), one that is missing is added (keeping its CW
// number unless a newer item already uses it).
function upgradeCollabBoard(items: StoredWorkItem[]): StoredWorkItem[] {
  const seeds = seedItems("collab-workspace");
  const seedTitles = new Set(seeds.map((s) => s.title));
  const next = items.map((i) => {
    const canonical = canonicalSeedTitle(i.title, seedTitles);
    if (!canonical || i.deleted_at) return i;
    return { ...i, title: canonical, status: "done" as const };
  });
  for (const s of seeds) {
    if (next.some((i) => i.title === s.title)) continue;
    const seqTaken = next.some((i) => i.seq === s.seq);
    next.push({ ...s, seq: seqTaken ? next.reduce((max, i) => Math.max(max, i.seq), 0) + 1 : s.seq });
  }
  return next.sort((a, b) => a.seq - b.seq);
}

export function loadWorkItems(projectId: string): StoredWorkItem[] {
  try {
    const raw = localStorage.getItem(storageKey(projectId));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const stored = parsed as StoredWorkItem[];
        if (projectId !== "collab-workspace" || localStorage.getItem(NEXTGEN_FLAG)) return stored;
        const upgraded = upgradeCollabBoard(stored);
        saveWorkItems(projectId, upgraded);
        localStorage.setItem(NEXTGEN_FLAG, "1");
        return upgraded;
      }
    }
  } catch {
    // corrupt JSON or storage unavailable: fall back to the seed data
  }
  return seedItems(projectId);
}

export function saveWorkItems(projectId: string, items: StoredWorkItem[]): void {
  try {
    localStorage.setItem(storageKey(projectId), JSON.stringify(items));
  } catch {
    // quota exceeded or storage blocked: changes stay in memory only
  }
}

// Soft-deleted items keep their seq, so keys are never reused.
export function addWorkItem(items: StoredWorkItem[], projectId: string, input: NewWorkItemInput): StoredWorkItem[] {
  const seq = items.reduce((max, i) => Math.max(max, i.seq), 0) + 1;
  const item: StoredWorkItem = {
    id: crypto.randomUUID(),
    seq,
    project_id: projectId,
    title: input.title.trim(),
    description: input.description.trim() || null,
    status: input.status,
    priority: input.priority,
    assignee_id: input.assignee_id ?? null,
    deleted_at: null,
    created_at: new Date().toISOString(),
  };
  return [...items, item];
}

export function updateWorkItem(items: StoredWorkItem[], id: string, patch: Partial<WorkItem>): StoredWorkItem[] {
  return items.map((i) => (i.id === id ? { ...i, ...patch } : i));
}

export function softDeleteWorkItem(items: StoredWorkItem[], id: string): StoredWorkItem[] {
  return updateWorkItem(items, id, { deleted_at: new Date().toISOString() });
}

export function restoreWorkItem(items: StoredWorkItem[], id: string): StoredWorkItem[] {
  return updateWorkItem(items, id, { deleted_at: null });
}

// ---------------------------------------------------------------- cloud (Supabase)
// The table has no sequence column, so seq is each item's rank by created_at within its project.
// Items are only ever soft-deleted, so ranks (and ERA-style keys) never shift.

export function assignSeq(rows: WorkItem[]): StoredWorkItem[] {
  const counters = new Map<string, number>();
  return [...rows]
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((row) => {
      const seq = (counters.get(row.project_id) ?? 0) + 1;
      counters.set(row.project_id, seq);
      return { ...row, seq };
    });
}

// Applies a row from an insert, an update or a realtime event. New rows are the newest, so they take the next seq.
export function mergeWorkItemRow(items: StoredWorkItem[], row: WorkItem): StoredWorkItem[] {
  if (items.some((i) => i.id === row.id)) return items.map((i) => (i.id === row.id ? { ...row, seq: i.seq } : i));
  return [...items, { ...row, seq: items.reduce((max, i) => Math.max(max, i.seq), 0) + 1 }];
}

function client() {
  if (!supabase) throw new Error("Supabase is not configured.");
  return supabase;
}

export async function fetchCloudWorkItems(projectUuid: string): Promise<StoredWorkItem[]> {
  const { data, error } = await client().from("work_items").select("*").eq("project_id", projectUuid);
  if (error) throw new Error(error.message);
  return assignSeq(data);
}

export async function fetchCloudWorkItemsForProjects(projectUuids: string[]): Promise<StoredWorkItem[]> {
  if (projectUuids.length === 0) return [];
  const { data, error } = await client().from("work_items").select("*").in("project_id", projectUuids);
  if (error) throw new Error(error.message);
  return assignSeq(data);
}

export async function insertCloudWorkItem(projectUuid: string, input: NewWorkItemInput): Promise<WorkItem> {
  const { data, error } = await client()
    .from("work_items")
    .insert({
      project_id: projectUuid,
      title: input.title.trim(),
      description: input.description.trim() || null,
      status: input.status,
      priority: input.priority,
      assignee_id: input.assignee_id ?? null,
    })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}

// Only real columns are sent. RLS hides rows from non-members rather than erroring, so zero rows back means "not allowed".
export async function updateCloudWorkItem(id: string, patch: Partial<WorkItem>): Promise<void> {
  const { title, description, status, priority, assignee_id, deleted_at } = patch;
  // Undefined fields are dropped when the body is serialized, so only the keys in the patch are written.
  const columns: Partial<WorkItem> = { title, description, status, priority, assignee_id, deleted_at };
  const { data, error } = await client().from("work_items").update(columns).eq("id", id).select("id");
  if (error) throw new Error(error.message);
  if (data.length === 0) throw new Error("That work item could not be updated.");
}

export type WorkItemChange = { type: "INSERT" | "UPDATE" | "DELETE"; row: WorkItem };

export type RealtimeStatus = "connected" | "connecting" | "offline" | "error";

// A teammate currently viewing the board (Supabase Realtime Presence payload).
export type Viewer = { id: string; name: string; avatar_url: string | null; role: string };

export type WorkItemsSubscription = {
  onChange: (change: WorkItemChange) => void;
  onStatus: (status: RealtimeStatus) => void;
  onPresence: (viewers: Viewer[]) => void;
};

const isViewer = (value: unknown): value is Viewer =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Viewer).id === "string" &&
  typeof (value as Viewer).name === "string";

// Needs the table in the supabase_realtime publication (see supabase/realtime.sql). RLS applies to what is delivered.
// supabase-js reconnects the socket and re-joins the channel by itself (and picks up refreshed auth tokens), so each
// SUBSCRIBED after the first is a reconnect: presence is re-tracked and the caller is told via onStatus.
export function subscribeWorkItems(projectUuid: string, viewer: Viewer | null, handlers: WorkItemsSubscription) {
  const channel = client().channel(`work_items_changes:${projectUuid}`, {
    config: { presence: { key: viewer?.id ?? `anon-${crypto.randomUUID()}` } },
  });

  channel
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "work_items", filter: `project_id=eq.${projectUuid}` },
      (payload) => {
        const type = payload.eventType;
        const row = (type === "DELETE" ? payload.old : payload.new) as Partial<WorkItem>;
        if (row.id) handlers.onChange({ type, row: row as WorkItem });
      }
    )
    .on("presence", { event: "sync" }, () => {
      const byId = new Map<string, Viewer>();
      for (const metas of Object.values(channel.presenceState())) {
        for (const meta of metas) if (isViewer(meta)) byId.set(meta.id, meta);
      }
      handlers.onPresence([...byId.values()]);
    });

  handlers.onStatus("connecting");
  channel.subscribe((status) => {
    if (status === "SUBSCRIBED") {
      handlers.onStatus("connected");
      if (viewer) void channel.track(viewer);
    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") handlers.onStatus("error");
    else handlers.onStatus("offline"); // CLOSED
  });
  return channel;
}

// "storage" only fires in other tabs, so code that saves cards outside a board announces it to this tab's views.
const CHANGED_EVENT = "collab-workspace:work-items-changed";

export function announceWorkItems(projectId: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: projectId }));
}

// Local preview: other tabs on the same browser write the same localStorage key, which fires "storage" here.
export function subscribeLocalWorkItems(projectId: string, onItems: (items: StoredWorkItem[]) => void): () => void {
  const onStorage = (e: Event) => {
    if ((e as StorageEvent).key === storageKey(projectId)) onItems(loadWorkItems(projectId));
  };
  const onChanged = (e: Event) => {
    if ((e as CustomEvent<string>).detail === projectId) onItems(loadWorkItems(projectId));
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGED_EVENT, onChanged);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGED_EVENT, onChanged);
  };
}

export function unsubscribeWorkItems(channel: ReturnType<typeof subscribeWorkItems>): void {
  void supabase?.removeChannel(channel);
}
