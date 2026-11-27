// Cloud copy of saved AI reviews (Supabase table code_reviews, see supabase/code_reviews.sql). localStorage stays the
// working copy: every change is saved there first and mirrored here in the background, and a missing table only turns
// sync off for the session.
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_CHAT_MESSAGES, MAX_SAVED_REVIEWS, normalizeReports, type CodeReviewReport, type ReviewChatMessage } from "./code-review";
import type { Database, Json } from "./database.types";
import { supabase } from "./supabase";

type Db = Pick<SupabaseClient<Database>, "from">;
type DbError = { code?: string; message?: string } | null | undefined;

export const CODE_REVIEWS_SETUP_NOTICE = "Run supabase/code_reviews.sql in the Supabase SQL editor to enable cloud sync for reviews.";

// Postgres says 42P01 for a missing table; PostgREST says PGRST205 (table) or PGRST204 (column) when its schema cache
// does not have it. RLS, auth and network errors do not match, so they still count as real failures.
export function isMissingTableError(error: DbError): boolean {
  if (!error) return false;
  const message = error.message ?? "";
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "PGRST204" ||
    /schema cache|relation .*code_reviews.* does not exist|could not find the table/i.test(message)
  );
}

export class CloudReviewsMissingError extends Error {
  constructor() {
    super(CODE_REVIEWS_SETUP_NOTICE);
    this.name = "CloudReviewsMissingError";
  }
}

// Once the table is found missing, nothing more is sent this session (a page reload tries again).
let unavailable = false;
export const isCloudReviewsUnavailable = () => unavailable;
// For tests.
export const resetCloudReviewAvailability = () => {
  unavailable = false;
};

function client(): Db {
  if (!supabase) throw new Error("Supabase is not configured.");
  return supabase;
}

function check(error: DbError): void {
  if (!error) return;
  if (isMissingTableError(error)) {
    unavailable = true;
    throw new CloudReviewsMissingError();
  }
  throw new Error(error.message || "Cloud sync failed.");
}

function ready(): void {
  if (unavailable) throw new CloudReviewsMissingError();
}

export async function fetchCloudReviews(projectUuid: string, db: Db = client()): Promise<CodeReviewReport[]> {
  ready();
  const { data, error } = await db
    .from("code_reviews")
    .select("id, report, created_at")
    .eq("project_id", projectUuid)
    .order("created_at", { ascending: false })
    .limit(MAX_SAVED_REVIEWS);
  check(error);
  // A row only counts when its report is a real review carrying the row's own id.
  const rows = (data ?? []) as { id: string; report: unknown }[];
  const matching = rows.filter((row) => typeof row.report === "object" && row.report !== null && (row.report as { id?: unknown }).id === row.id);
  return normalizeReports(matching.map((row) => row.report));
}

export async function upsertCloudReview(projectUuid: string, report: CodeReviewReport, db: Db = client()): Promise<void> {
  ready();
  const { error } = await db
    .from("code_reviews")
    .upsert({ id: report.id, project_id: projectUuid, report: report as unknown as Json, created_at: report.createdAt }, { onConflict: "project_id,id" });
  check(error);
}

export async function deleteCloudReview(projectUuid: string, reviewIds: string | string[], db: Db = client()): Promise<void> {
  ready();
  const ids = [reviewIds].flat();
  if (ids.length === 0) return;
  const { error } = await db.from("code_reviews").delete().eq("project_id", projectUuid).in("id", ids);
  check(error);
}

// The cloud keeps the newest MAX_SAVED_REVIEWS per project, like the browser.
export async function pruneCloudReviews(projectUuid: string, olderThan: string, db: Db = client()): Promise<void> {
  ready();
  const { error } = await db.from("code_reviews").delete().eq("project_id", projectUuid).lt("created_at", olderThan);
  check(error);
}

// ---------------------------------------------------------------- merging

const stamp = (r: CodeReviewReport) => r.updatedAt ?? r.createdAt;
const richness = (r: CodeReviewReport) =>
  (r.chat?.length ?? 0) + r.findings.filter((f) => f.status !== "open").length + r.findings.filter((f) => f.workItemKey).length;

// Two copies of one review: the more recently changed one wins (on a tie, the one with more in it). A linked work item
// is never dropped, because losing the link would let the same finding become a second card, and both chat threads
// are joined (messages are never edited or removed).
function combine(a: CodeReviewReport, b: CodeReviewReport): CodeReviewReport {
  const bWins = stamp(b) > stamp(a) || (stamp(b) === stamp(a) && richness(b) > richness(a));
  const [winner, other] = bWins ? [b, a] : [a, b];
  const findings = winner.findings.map((f) => {
    const linked = f.workItemKey ? undefined : other.findings.find((o) => o.id === f.id)?.workItemKey;
    return linked ? { ...f, workItemKey: linked } : f;
  });
  const byId = new Map<string, ReviewChatMessage>();
  for (const m of [...(other.chat ?? []), ...(winner.chat ?? [])]) byId.set(m.id, m);
  const chat = [...byId.values()].sort((x, y) => x.createdAt.localeCompare(y.createdAt)).slice(-MAX_CHAT_MESSAGES);
  return { ...winner, findings, ...(winner.chat || other.chat ? { chat } : {}) };
}

// One list from this browser's reviews and the cloud's, newest first, at most MAX_SAVED_REVIEWS. `seenInCloud` holds ids
// this browser has seen in the cloud before: such a review missing from the cloud now was deleted on another device,
// so it is dropped here too instead of being uploaded again.
export function mergeReviews(local: CodeReviewReport[], cloud: CodeReviewReport[], seenInCloud: ReadonlySet<string> = new Set()): CodeReviewReport[] {
  const byId = new Map<string, CodeReviewReport>();
  for (const r of cloud) byId.set(r.id, byId.has(r.id) ? combine(byId.get(r.id)!, r) : r);
  for (const r of local) {
    const there = byId.get(r.id);
    if (there) byId.set(r.id, combine(r, there));
    else if (!seenInCloud.has(r.id)) byId.set(r.id, r);
  }
  return [...byId.values()].sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, MAX_SAVED_REVIEWS);
}

// Enough to tell whether the cloud copy is behind the merged one.
export const reviewFingerprint = (r: CodeReviewReport) =>
  [stamp(r), r.chat?.length ?? 0, ...r.findings.map((f) => `${f.status}:${f.workItemKey ?? ""}`)].join("|");

// ---------------------------------------------------------------- ids seen in the cloud (per cloud project)

const seenKey = (projectUuid: string) => `collab-workspace:code-reviews-cloud-ids:${projectUuid}`;

export function loadSeenIds(projectUuid: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(seenKey(projectUuid)) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveSeenIds(projectUuid: string, ids: Iterable<string>): void {
  try {
    localStorage.setItem(seenKey(projectUuid), JSON.stringify([...new Set(ids)].slice(-200)));
  } catch {
    // storage blocked: the next sync may upload a review deleted elsewhere again
  }
}
