"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { AlertCircle, Check, ChevronDown, Cloud, CloudOff, HardDrive, KeyRound, Loader2, Lock, ScanSearch, Trash2 } from "lucide-react";
import ReviewReport from "@/components/reviews/review-report";
import {
  appendReviewChat,
  buildChatContext,
  clearReviews,
  deleteReview,
  loadReviews,
  parseReviewTarget,
  patchChat,
  patchFinding,
  saveReview,
  updateFindingStatus,
  type CodeReviewReport,
  type FindingStatus,
  type RefType,
  type ReviewChatMessage,
  type ReviewFinding,
} from "@/lib/code-review";
import { slugify, type ProjectRecord } from "@/lib/projects";
import { useProjects } from "@/lib/projects-context";
import { createWorkItemForFinding } from "@/lib/review-work-item";
import { useStorageTarget } from "@/lib/storage-target";
import { useReviewSync, type ReviewSyncStatus } from "@/lib/use-review-sync";
import { supabase } from "@/lib/supabase";
import { useIsClient } from "@/lib/use-is-client";

type Source = "local" | "github";

const SYNC_PILLS: Record<ReviewSyncStatus, { label: string; tone: string; title: string }> = {
  synced: { label: "Synced", tone: "border-emerald-200 bg-emerald-50 text-emerald-700", title: "Reviews sync with your workspace in Supabase." },
  syncing: { label: "Syncing…", tone: "border-neutral-200 bg-neutral-50 text-neutral-600", title: "Checking the cloud copy." },
  local: { label: "Local only", tone: "border-neutral-200 bg-neutral-50 text-neutral-600", title: "Saved in this browser. Sign in to sync reviews across devices." },
  "needs-setup": {
    label: "Run supabase/code_reviews.sql to enable cloud sync",
    tone: "border-amber-200 bg-amber-50 text-amber-800",
    title: "Reviews are saved in this browser until the code_reviews table exists in Supabase.",
  },
  error: { label: "Sync failed · saved in this browser", tone: "border-amber-200 bg-amber-50 text-amber-800", title: "" },
};

function SyncPill({ status, error }: { status: ReviewSyncStatus; error: string | null }) {
  const pill = SYNC_PILLS[status];
  const Icon = status === "synced" ? Cloud : status === "syncing" ? Loader2 : status === "local" ? HardDrive : CloudOff;
  return (
    <span
      role="status"
      title={status === "error" ? (error ?? "Cloud sync failed.") : pill.title}
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${pill.tone}`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${status === "syncing" ? "animate-spin" : ""}`} aria-hidden />
      <span className="min-w-0">{pill.label}</span>
    </span>
  );
}
type Notice = { code: string; text: string };
type ApiResponse = { ok: true; report: CodeReviewReport } | { ok: false; code: string; error: string };
type ChatResponse = { ok: true; reply: string } | { ok: false; code: string; error: string };

// JSON, plus the Supabase session when signed in (the server requires it off localhost).
async function apiHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (session) headers.Authorization = `Bearer ${session.access_token}`;
  return headers;
}

const NOTICE_TITLES: Record<string, string> = {
  missing_key: "AI review isn't set up on this server",
  private_blocked: "Blocked to protect private code",
  unauthorized: "Sign in required",
  no_changes: "Nothing to review",
};

const card = "rounded-xl border border-neutral-200 bg-white p-4 shadow-xs";
const input =
  "w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500";
const tab = (active: boolean) =>
  `rounded px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
    active ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-600 hover:text-neutral-900"
  }`;

// Same hosts the server treats as local. (The server decides; this only picks which controls to offer.)
const isLocalPage = () => /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(window.location.hostname);

type RecentItem = { ref: string; label: string; title: string };
type Recent = { url: string; pr: RecentItem[]; commit: RecentItem[]; error: string | null };
type ActivityResponse =
  | { ok: true; commits: { sha: string; shortSha: string; message: string }[]; pulls: { number: number; title: string }[] }
  | { ok: false; error: string };

// Recent PRs and commits from the same route as the Overview's activity widget.
function RecentPicker({ url, refType, selected, onPick }: { url: string; refType: RefType; selected: string; onPick: (ref: string) => void }) {
  const [recent, setRecent] = useState<Recent | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiHeaders()
      .then((headers) => fetch(`/api/github-activity?url=${encodeURIComponent(url)}`, { signal: controller.signal, headers }))
      .then((res) => res.json() as Promise<ActivityResponse>)
      .then((data) =>
        setRecent(
          data.ok
            ? {
                url,
                pr: data.pulls.map((p) => ({ ref: String(p.number), label: `#${p.number}`, title: p.title })),
                commit: data.commits.map((c) => ({ ref: c.sha, label: c.shortSha, title: c.message })),
                error: null,
              }
            : { url, pr: [], commit: [], error: data.error }
        )
      )
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setRecent({ url, pr: [], commit: [], error: "Could not load recent activity." });
      });
    return () => controller.abort();
  }, [url]);

  if (recent?.url !== url) return <p className="text-xs text-neutral-500">Loading recent activity…</p>;
  const items = recent[refType];
  const what = refType === "pr" ? "pull requests" : "commits";
  if (items.length === 0) {
    return (
      <p className="text-xs text-neutral-500">
        {recent.error ?? `No recent ${what} listed.`} You can still type the {refType === "pr" ? "number" : "SHA"} above.
      </p>
    );
  }
  return (
    <ul aria-label={`Recent ${what}`} className="max-h-44 divide-y divide-neutral-100 overflow-y-auto rounded-md border border-neutral-200">
      {items.map((item) => (
        <li key={item.ref}>
          <button
            type="button"
            aria-pressed={selected === item.ref}
            onClick={() => onPick(item.ref)}
            className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-neutral-50 ${selected === item.ref ? "bg-red-50" : ""}`}
          >
            <span className="shrink-0 font-mono text-red-600">{item.label}</span>
            <span className="truncate text-neutral-700">{item.title}</span>
            {selected === item.ref && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden />}
          </button>
        </li>
      ))}
    </ul>
  );
}

function NoticeBox({ notice }: { notice: Notice }) {
  const soft = notice.code in NOTICE_TITLES;
  const Icon = notice.code === "private_blocked" ? Lock : notice.code === "missing_key" ? KeyRound : AlertCircle;
  return (
    <div
      role="alert"
      className={`flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm ${
        soft ? "border-amber-200 bg-amber-50 text-amber-800" : "border-red-200 bg-red-50 text-red-700"
      }`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0">
        {NOTICE_TITLES[notice.code] && <p className="font-semibold">{NOTICE_TITLES[notice.code]}</p>}
        <p className="break-words">{notice.text}</p>
      </div>
    </div>
  );
}

function History({
  reviews,
  selectedId,
  onSelect,
  onDelete,
  onClear,
}: {
  reviews: CodeReviewReport[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <details className={`${card} group`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-neutral-700">
        <ChevronDown className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0" aria-hidden />
        Recent Reviews ({reviews.length})<span className="ml-auto text-xs font-normal text-neutral-400">saved in this browser · last 20</span>
      </summary>
      {reviews.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-500">No reviews yet.</p>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-neutral-100">
            {reviews.map((r) => (
              <li key={r.id} className="flex items-center gap-2">
                <button
                  type="button"
                  aria-current={r.id === selectedId}
                  onClick={() => onSelect(r.id)}
                  className={`min-w-0 flex-1 rounded px-2 py-1.5 text-left hover:bg-neutral-50 ${r.id === selectedId ? "bg-neutral-100" : ""}`}
                >
                  <span className="block truncate text-sm font-medium text-neutral-800">{r.target}</span>
                  <span className="block text-xs text-neutral-500">
                    {new Date(r.createdAt).toLocaleString()} · {r.findings.length} {r.findings.length === 1 ? "finding" : "findings"} · {r.mergeRisk} risk
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(r.id)}
                  aria-label={`Delete review of ${r.target}`}
                  className="rounded p-1.5 text-neutral-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={onClear} className="mt-2 text-xs font-medium text-neutral-500 hover:text-red-600">
            Clear all reviews
          </button>
        </>
      )}
    </details>
  );
}

// Rendered only in the browser, so reading localStorage and window during the first render is safe.
function Workspace({ project }: { project: ProjectRecord }) {
  const local = isLocalPage();
  // A "Review →" link carries the source and target in the query. It fills the form in; the user still starts the run.
  const query = useSearchParams().toString();
  const linked = parseReviewTarget(new URLSearchParams(query));
  const sourceFor = (wanted: Source | null): Source => (wanted === "github" || !local ? "github" : "local");
  const [source, setSource] = useState<Source>(() => sourceFor(linked.source));
  const [refType, setRefType] = useState<RefType>(linked.refType);
  const [ref, setRef] = useState(linked.ref);
  // For private repos. Lives in this component only, goes in the request body, and is cleared after a successful run.
  const [token, setToken] = useState("");
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [history, setHistory] = useState(() => loadReviews(project.id));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [seenQuery, setSeenQuery] = useState(query);
  // Following another link while this page is already open fills the form again.
  if (query !== seenQuery) {
    setSeenQuery(query);
    if (linked.source) {
      setSource(sourceFor(linked.source));
      if (linked.source === "github") {
        setRefType(linked.refType);
        setRef(linked.ref);
      }
      setNotice(null);
    }
  }
  const target = useStorageTarget();
  // Signed in, reviews are merged with the workspace's cloud copy and every change is mirrored there.
  const cloudSync = useReviewSync(project.id, target, setHistory);
  const current = history.find((r) => r.id === selectedId) ?? history[0];
  const githubUrl = project.github_url.trim();
  const canRun = source === "local" ? local : githubUrl !== "" && ref.trim() !== "";

  const setFindingStatus = (reviewId: string, findingId: string, status: FindingStatus) => {
    updateFindingStatus(project.id, reviewId, findingId, status);
    setHistory((list) => patchFinding(list, reviewId, findingId, { status }));
    cloudSync.mirror(reviewId);
  };

  const createWorkItem = async (review: CodeReviewReport, finding: ReviewFinding) => {
    const { key } = await createWorkItemForFinding({
      projectId: project.id,
      reviewId: review.id,
      target: review.target,
      finding,
      workspaceId: target.mode === "cloud" ? target.workspaceId : null,
    });
    setHistory((list) => patchFinding(list, review.id, finding.id, { workItemKey: key }));
    cloudSync.mirror(review.id);
  };

  // Throws a readable message on failure; the chat panel shows it and puts the question back.
  const askAboutReview = async (review: CodeReviewReport, question: string) => {
    const context = buildChatContext(review, review.chat ?? [], question);
    let res: Response;
    try {
      res = await fetch("/api/code-review/chat", {
        method: "POST",
        headers: await apiHeaders(),
        body: JSON.stringify({ context, question, isPublic: project.is_public }),
      });
    } catch {
      throw new Error("Could not reach the server. Check your connection and try again.");
    }
    const data = (await res.json().catch(() => null)) as ChatResponse | null;
    if (!data) throw new Error(res.status === 504 ? "The server timed out. Try again." : `The server sent an unexpected response (HTTP ${res.status}).`);
    if (!data.ok) throw new Error(data.error);
    const asked: ReviewChatMessage = { id: crypto.randomUUID(), role: "user", text: question, createdAt: new Date().toISOString() };
    const answered: ReviewChatMessage = { id: crypto.randomUUID(), role: "assistant", text: data.reply, createdAt: new Date().toISOString() };
    appendReviewChat(project.id, review.id, [asked, answered]);
    // In memory too, so the answer shows even if the browser cannot store it.
    setHistory((list) => patchChat(list, review.id, [asked, answered]));
    cloudSync.mirror(review.id);
  };

  const switchRefType = (next: RefType) => {
    setRefType(next);
    setRef("");
  };

  const run = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canRun || running) return;
    setRunning(true);
    setNotice(null);
    try {
      const headers = await apiHeaders();
      const body =
        source === "local"
          ? { source, projectId: project.id, isPublic: project.is_public }
          : { source, githubUrl, refType, ref: ref.trim(), token: token.trim() || undefined, isPublic: project.is_public };
      const res = await fetch("/api/code-review", { method: "POST", headers, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as ApiResponse | null;
      if (!data) {
        const text = res.status === 504 ? "The server timed out. Try a smaller change." : `The server sent an unexpected response (HTTP ${res.status}).`;
        setNotice({ code: "bad_response", text });
      } else if (!data.ok) {
        setNotice({ code: data.code, text: data.error });
      } else {
        // The new report goes first even if the browser refuses to store it.
        setHistory(saveReview(project.id, data.report));
        cloudSync.mirror(data.report.id);
        setSelectedId(data.report.id);
        setToken("");
      }
    } catch {
      setNotice({ code: "network", text: "Could not reach the server. Check your connection and try again." });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      <form onSubmit={run} className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-800">
            <ScanSearch className="h-4 w-4 text-red-600" aria-hidden /> AI Code Review
          </h2>
          <div role="group" aria-label="Review source" className="flex rounded-md bg-neutral-100 p-0.5">
            <button type="button" aria-pressed={source === "local"} disabled={!local} onClick={() => setSource("local")} className={tab(source === "local")}>
              Local Working Tree
            </button>
            <button type="button" aria-pressed={source === "github"} onClick={() => setSource("github")} className={tab(source === "github")}>
              GitHub PR / Commit
            </button>
          </div>
          {!local && <span className="text-xs text-neutral-500">Local reviews work on localhost only.</span>}
          <span className="ml-auto min-w-0">
            <SyncPill status={cloudSync.status} error={cloudSync.error} />
          </span>
        </div>

        {source === "local" ? (
          <p className="text-sm text-neutral-600">
            Reviews your uncommitted changes in this project&apos;s folder, including new files that git doesn&apos;t ignore.
          </p>
        ) : githubUrl === "" ? (
          <p className="text-sm text-neutral-500">No GitHub repository is linked yet. Add one in Project Settings.</p>
        ) : (
          <div className="space-y-3">
            <p className="truncate font-mono text-xs text-neutral-500">{githubUrl}</p>
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="What to review" className="flex rounded-md bg-neutral-100 p-0.5">
                <button type="button" aria-pressed={refType === "commit"} onClick={() => switchRefType("commit")} className={tab(refType === "commit")}>
                  Commit
                </button>
                <button type="button" aria-pressed={refType === "pr"} onClick={() => switchRefType("pr")} className={tab(refType === "pr")}>
                  Pull Request
                </button>
              </div>
              <label htmlFor="cr-ref" className="sr-only">
                {refType === "pr" ? "Pull request number" : "Commit SHA"}
              </label>
              <input
                id="cr-ref"
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                placeholder={refType === "pr" ? "PR number, e.g. 12" : "Commit SHA (7–40 characters)"}
                className={`${input} max-w-xs flex-1`}
              />
            </div>
            <RecentPicker url={githubUrl} refType={refType} selected={ref} onPick={setRef} />
            <div className="max-w-md">
              <label htmlFor="cr-token" className="mb-1 block text-xs font-medium text-neutral-600">
                GitHub token <span className="font-normal text-neutral-400">(private repos only · used once, never saved)</span>
              </label>
              <input
                id="cr-token"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="ghp_… or github_pat_…"
                className={input}
              />
            </div>
          </div>
        )}

        <p className="text-xs text-neutral-500">
          Up to 30 KB of the diff is sent to Google&apos;s Gemini API. Known secret files, lockfiles and binaries are left out, but a key typed into
          an ordinary source file is not detected.
        </p>
        <button
          type="submit"
          disabled={!canRun || running}
          className="flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
        >
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ScanSearch className="h-4 w-4" aria-hidden />}
          {running ? "Reviewing… (up to a minute)" : source === "local" ? "Review Local Diff" : "Run AI Review"}
        </button>
        {notice && <NoticeBox notice={notice} />}
      </form>

      {current && (
        <ReviewReport
          key={current.id}
          report={current}
          actions={{
            project: { id: project.id, name: project.name },
            canCreate: target.mode !== "loading",
            onSetStatus: (findingId, status) => setFindingStatus(current.id, findingId, status),
            onCreateWorkItem: (finding) => createWorkItem(current, finding),
          }}
          onAsk={(question) => askAboutReview(current, question)}
        />
      )}

      <History
        reviews={history}
        selectedId={current?.id}
        onSelect={setSelectedId}
        onDelete={(id) => {
          setHistory(deleteReview(project.id, id));
          cloudSync.remove([id]);
        }}
        onClear={() => {
          const message = cloudSync.cloud
            ? "Delete all saved reviews for this project? They are also removed from the cloud for everyone in this workspace."
            : "Delete all saved reviews for this project in this browser?";
          if (!window.confirm(message)) return;
          const ids = history.map((r) => r.id);
          setHistory(clearReviews(project.id));
          cloudSync.remove(ids);
        }}
      />

      {!current && (
        <p className="flex items-center justify-center gap-1.5 py-6 text-sm text-neutral-500">
          <ScanSearch className="h-4 w-4" aria-hidden /> Run a review to see the summary, walkthrough and findings here.
        </p>
      )}
    </div>
  );
}

export default function CodeReviewView({ projectId }: { projectId: string }) {
  const { projects } = useProjects();
  const isClient = useIsClient();
  // The server only knows the seeded projects; the saved registry is read after hydration.
  if (!isClient) return <div className="h-40" aria-busy="true" />;
  const project = projects.find((p) => p.id === projectId) ?? projects.find((p) => slugify(p.name) === projectId);
  if (!project) return <p className="p-6 text-sm text-neutral-500">Project not found.</p>;
  return <Workspace key={project.id} project={project} />;
}
