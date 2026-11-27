// Turns an AI review finding into a Kanban card, at most once.
import { logActivity } from "./activity-log";
import { ensureCloudProject } from "./cloud-projects";
import { loadReviews, updateFinding, type ReviewFinding, type ReviewSeverity } from "./code-review";
import type { WorkItem } from "./database.types";
import { loadCloudBoard } from "./use-work-items";
import {
  addWorkItem,
  announceWorkItems,
  fetchCloudWorkItems,
  insertCloudWorkItem,
  loadWorkItems,
  mergeWorkItemRow,
  saveWorkItems,
  workItemKey,
  type NewWorkItemInput,
  type StoredWorkItem,
  type WorkItemPriority,
} from "./work-items-storage";

export const priorityForSeverity = (severity: ReviewSeverity): WorkItemPriority =>
  severity === "critical" || severity === "high" ? "high" : severity === "medium" ? "medium" : "low";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

// A description line starting with "[" or "- [" is read as metadata: a blocker, a comment with an author, a sub-task.
// The finding was written by a model that read the diff, so any such line is quoted to keep it plain text.
const METADATA_LINE = /^\s*(?:\[|[-*]\s+\[)/;
const asPlainText = (text: string) =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => (METADATA_LINE.test(line) ? `> ${line}` : line))
    .join("\n");

export function workItemFromFinding(finding: ReviewFinding, target: string): NewWorkItemInput {
  const place = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
  const description = [
    `From an AI code review of ${oneLine(target)} (${finding.severity}, ${finding.category}). AI-generated: check it before acting.`,
    `File: ${oneLine(place)}`,
    finding.detail,
    finding.suggestedFix ? `Suggested fix:\n${finding.suggestedFix}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { title: oneLine(finding.title), description: asPlainText(description), status: "backlog", priority: priorityForSeverity(finding.severity) };
}

// The cloud calls, injectable so tests can run without Supabase.
export type CloudBoard = {
  ensureProject: (workspaceId: string, projectId: string) => Promise<string>;
  openBoard: (projectUuid: string, projectId: string) => Promise<StoredWorkItem[]>;
  insert: (projectUuid: string, input: NewWorkItemInput) => Promise<WorkItem>;
  fetch: (projectUuid: string) => Promise<StoredWorkItem[]>;
};

const supabaseBoard: CloudBoard = {
  ensureProject: ensureCloudProject,
  openBoard: (projectUuid, projectId) => loadCloudBoard(projectUuid, projectId, () => false),
  insert: insertCloudWorkItem,
  fetch: fetchCloudWorkItems,
};

async function addCard(projectId: string, input: NewWorkItemInput, workspaceId: string | null, cloud: CloudBoard): Promise<StoredWorkItem> {
  if (!workspaceId) {
    const next = addWorkItem(loadWorkItems(projectId), projectId, input);
    const card = next[next.length - 1];
    saveWorkItems(projectId, next);
    // saveWorkItems stays quiet when storage fails, and a finding must never point at a card that was not kept.
    if (!loadWorkItems(projectId).some((i) => i.id === card.id)) {
      throw new Error("This browser could not save the work item. Check that its storage is not full or blocked.");
    }
    return card;
  }
  const projectUuid = await cloud.ensureProject(workspaceId, projectId);
  const board = await cloud.openBoard(projectUuid, projectId);
  const row = await cloud.insert(projectUuid, input);
  // The card now exists, so nothing below may fail the call: a retry would insert it again.
  const latest = await cloud.fetch(projectUuid).catch(() => board);
  const rows = mergeWorkItemRow(latest, row);
  saveWorkItems(projectId, rows); // the local read cache, as the board keeps it
  return rows.find((i) => i.id === row.id)!;
}

type Request = {
  projectId: string;
  reviewId: string;
  target: string;
  finding: ReviewFinding;
  workspaceId: string | null; // null: this browser's local board
  cloud?: CloudBoard;
};

type Created = { key: string; created: boolean };

const inFlight = new Map<string, Promise<Created>>();

export function createWorkItemForFinding({ projectId, reviewId, target, finding, workspaceId, cloud = supabaseBoard }: Request): Promise<Created> {
  const id = `${projectId}/${reviewId}/${finding.id}`;
  const running = inFlight.get(id);
  if (running) return running;

  const task = (async (): Promise<Created> => {
    // Storage is checked too: another tab may have created the card since this page loaded the finding.
    const saved = loadReviews(projectId).find((r) => r.id === reviewId)?.findings.find((f) => f.id === finding.id);
    const existing = finding.workItemKey ?? saved?.workItemKey;
    if (existing) return { key: existing, created: false };

    const input = workItemFromFinding(finding, target);
    const card = await addCard(projectId, input, workspaceId, cloud);
    const key = workItemKey(projectId, card.seq);
    updateFinding(projectId, reviewId, finding.id, { workItemKey: key });
    announceWorkItems(projectId);
    logActivity({ kind: "task", title: "Work item created from code review", detail: `${key}: ${input.title}` });
    return { key, created: true };
  })().finally(() => inFlight.delete(id));

  inFlight.set(id, task);
  return task;
}
