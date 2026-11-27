"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { ArrowRight, Check, ChevronDown, Copy, Loader2, MessageSquare, Plus, RotateCcw, Send, SquareKanban, X } from "lucide-react";
import {
  CATEGORIES,
  formatFixPrompt,
  formatReviewMarkdown,
  groupWalkthrough,
  MAX_CHAT_QUESTION_CHARS,
  SEVERITIES,
  toMermaid,
  type CodeReviewReport,
  type FindingStatus,
  type MergeRisk,
  type ReviewCategory,
  type ReviewChatMessage,
  type ReviewFinding,
  type ReviewSeverity,
} from "@/lib/code-review";

export type FindingActions = {
  project: { id: string; name: string };
  canCreate: boolean; // false until we know whether the board is local or in the cloud
  onSetStatus: (findingId: string, status: FindingStatus) => void;
  onCreateWorkItem: (finding: ReviewFinding) => Promise<void>;
};

const card = "rounded-xl border border-neutral-200 bg-white p-4 shadow-xs";
const heading = "text-sm font-semibold text-neutral-700";

const RISK_TONES: Record<MergeRisk, string> = {
  low: "border-emerald-200 bg-emerald-50 text-emerald-700",
  medium: "border-amber-200 bg-amber-50 text-amber-700",
  high: "border-red-200 bg-red-50 text-red-700",
};

const STATUS_TONES: Record<Exclude<FindingStatus, "open">, string> = {
  resolved: "border-emerald-200 bg-emerald-50 text-emerald-700",
  dismissed: "border-neutral-200 bg-neutral-100 text-neutral-600",
};

const actionButton =
  "inline-flex items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:cursor-not-allowed disabled:opacity-60";

const SEVERITY_TONES: Record<ReviewSeverity, string> = {
  critical: "border-red-300 bg-red-100 text-red-800",
  high: "border-red-200 bg-red-50 text-red-700",
  medium: "border-amber-200 bg-amber-50 text-amber-700",
  low: "border-blue-200 bg-blue-50 text-blue-700",
  nit: "border-neutral-200 bg-neutral-100 text-neutral-600",
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  };
  return (
    <button type="button" onClick={copy} className={actionButton}>
      {state === "copied" ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}</span>
    </button>
  );
}

// One card per finding: once a ticket exists, the button is replaced by a link to it.
function WorkItemControl({ finding, actions }: { finding: ReviewFinding; actions: FindingActions }) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (finding.workItemKey) {
    return (
      <Link
        href={`/projects/${actions.project.id}/work-items`}
        title="Open the work items board"
        className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
      >
        <SquareKanban className="h-3.5 w-3.5" aria-hidden /> Work item {finding.workItemKey}
      </Link>
    );
  }

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      await actions.onCreateWorkItem(finding);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the work item.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <button type="button" onClick={create} disabled={creating || !actions.canCreate} className={actionButton}>
        {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
        {creating ? "Creating…" : "Create Work Item"}
      </button>
      {error && (
        <p role="alert" className="order-last w-full text-xs text-red-700">
          {error}
        </p>
      )}
    </>
  );
}

function FindingCard({ finding, actions }: { finding: ReviewFinding; actions: FindingActions }) {
  const closed = finding.status !== "open";
  return (
    <li className={`rounded-lg border border-neutral-200 p-3 ${closed ? "bg-neutral-50" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${SEVERITY_TONES[finding.severity] ?? SEVERITY_TONES.nit}`}>
          {finding.severity}
        </span>
        <span className="text-xs capitalize text-neutral-500">{finding.category}</span>
        {finding.status !== "open" && (
          <span className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${STATUS_TONES[finding.status] ?? STATUS_TONES.dismissed}`}>
            {finding.status}
          </span>
        )}
        <span className="ml-auto break-all font-mono text-xs text-neutral-500">
          {finding.file}
          {finding.line !== null && `:${finding.line}`}
        </span>
      </div>
      <h4 className={`mt-2 text-sm font-semibold ${closed ? "text-neutral-500" : "text-neutral-800"}`}>{finding.title}</h4>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-neutral-600">{finding.detail}</p>
      {finding.suggestedFix && (
        <div className="mt-2">
          <p className="text-xs font-medium text-neutral-500">Suggested fix</p>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-neutral-200 bg-neutral-50 p-2.5 font-mono text-xs text-neutral-700">
            {finding.suggestedFix}
          </pre>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <WorkItemControl finding={finding} actions={actions} />
        <CopyButton text={formatFixPrompt(actions.project.name, finding)} label="Copy Fix Prompt" />
        <div className="ml-auto flex gap-2">
          {closed ? (
            <button type="button" onClick={() => actions.onSetStatus(finding.id, "open")} className={actionButton}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reopen
            </button>
          ) : (
            <>
              <button type="button" onClick={() => actions.onSetStatus(finding.id, "resolved")} className={actionButton}>
                <Check className="h-3.5 w-3.5" aria-hidden /> Resolve
              </button>
              <button type="button" onClick={() => actions.onSetStatus(finding.id, "dismissed")} className={actionButton}>
                <X className="h-3.5 w-3.5" aria-hidden /> Dismiss
              </button>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

const select = "rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs capitalize outline-none focus:border-red-500";

function Findings({ findings, actions }: { findings: ReviewFinding[]; actions: FindingActions }) {
  const open = findings.filter((f) => f.status === "open").length;
  const [severity, setSeverity] = useState<ReviewSeverity | "all">("all");
  const [category, setCategory] = useState<ReviewCategory | "all">("all");
  const shown = SEVERITIES.flatMap((level) => findings.filter((f) => f.severity === level)).filter(
    (f) => (severity === "all" || f.severity === severity) && (category === "all" || f.category === category)
  );
  return (
    <section aria-labelledby="cr-findings" className={card}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="cr-findings" className={heading}>
          Findings ({shown.length === findings.length ? findings.length : `${shown.length} of ${findings.length}`})
        </h3>
        {findings.length > 0 && <span className="text-xs text-neutral-500">{open} open</span>}
        {findings.length > 0 && (
          <div className="ml-auto flex gap-2">
            <select aria-label="Filter by severity" value={severity} onChange={(e) => setSeverity(e.target.value as ReviewSeverity | "all")} className={select}>
              <option value="all">All severities</option>
              {SEVERITIES.map((value) => (
                <option key={value} value={value}>
                  {value} ({findings.filter((f) => f.severity === value).length})
                </option>
              ))}
            </select>
            <select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value as ReviewCategory | "all")} className={select}>
              <option value="all">All categories</option>
              {CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {value} ({findings.filter((f) => f.category === value).length})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {findings.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-500">No problems reported. That is not proof there are none.</p>
      ) : shown.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-500">No findings match these filters.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {shown.map((f) => (
            <FindingCard key={f.id} finding={f} actions={actions} />
          ))}
        </ul>
      )}
    </section>
  );
}

const QUICK_PROMPTS = ["Explain the highest-risk finding", "Draft a regression test", "Suggest a smaller PR split"];

// Follow-up questions about this review. Only answered pairs are saved; a failed question goes back into the box.
function ReviewChat({ messages, onAsk }: { messages: ReviewChatMessage[]; onAsk: (question: string) => Promise<void> }) {
  const [open, setOpen] = useState(messages.length > 0);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (!question || pending) return;
    setPending(question);
    setError(null);
    setDraft("");
    try {
      await onAsk(question);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The question could not be answered.");
      setDraft(question);
    } finally {
      setPending(null);
    }
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void ask(draft);
  };
  // Enter sends; Shift+Enter starts a new line.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void ask(draft);
    }
  };

  const bubble = "min-w-0 whitespace-pre-wrap rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere]";
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className={`${card} group`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-neutral-700">
        <ChevronDown className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0" aria-hidden />
        <MessageSquare className="h-4 w-4 text-red-600" aria-hidden />
        Ask about this review
        {messages.length > 0 && <span className="text-xs font-normal text-neutral-500">{messages.length} messages</span>}
      </summary>
      <div className="mt-3 space-y-3">
        {(messages.length > 0 || pending) && (
          <ol aria-label="Conversation" className="space-y-2">
            {messages.map((m) =>
              m.role === "user" ? (
                <li key={m.id} className="flex justify-end">
                  <p className={`${bubble} max-w-[85%] bg-neutral-100 text-neutral-800`}>{m.text}</p>
                </li>
              ) : (
                <li key={m.id} className="space-y-1.5">
                  <p className={`${bubble} border border-neutral-200 bg-white text-neutral-700`}>{m.text}</p>
                  <CopyButton text={m.text} label="Copy" />
                </li>
              )
            )}
            {pending && (
              <li className="space-y-2" aria-live="polite">
                <div className="flex justify-end">
                  <p className={`${bubble} max-w-[85%] bg-neutral-100 text-neutral-800`}>{pending}</p>
                </div>
                <p className="flex items-center gap-2 text-sm text-neutral-600">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Thinking… (up to 30 seconds)
                </p>
              </li>
            )}
          </ol>
        )}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Suggested questions">
          {QUICK_PROMPTS.map((prompt) => (
            <button key={prompt} type="button" disabled={pending !== null} onClick={() => void ask(prompt)} className={actionButton}>
              {prompt}
            </button>
          ))}
        </div>
        <form onSubmit={submit} className="flex items-end gap-2">
          <label htmlFor="cr-chat" className="sr-only">
            Your question about this review
          </label>
          <textarea
            id="cr-chat"
            rows={2}
            value={draft}
            maxLength={MAX_CHAT_QUESTION_CHARS}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={pending !== null}
            placeholder="Ask a follow-up question…"
            className="min-w-0 flex-1 resize-y rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={pending !== null || !draft.trim()}
            className="flex shrink-0 items-center gap-1.5 rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
          >
            <Send className="h-4 w-4" aria-hidden /> Send
          </button>
        </form>
        {error && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-sm text-red-700">
            {error}
          </p>
        )}
        <p className="text-xs text-neutral-500">
          Sends the saved summary, findings and this conversation (not the full diff) to Google&apos;s Gemini API. Replies are saved in this browser,
          last 20 messages.
        </p>
      </div>
    </details>
  );
}

export default function ReviewReport({
  report,
  actions,
  onAsk,
}: {
  report: CodeReviewReport;
  actions: FindingActions;
  onAsk: (question: string) => Promise<void>;
}) {
  const mermaid = toMermaid(report.sequence);
  return (
    <div className="space-y-4">
      <section aria-labelledby="cr-summary" className={card}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 id="cr-summary" className={heading}>
            Summary
          </h3>
          <span className="inline-flex items-center gap-1.5 text-xs text-neutral-600">
            Effort {report.effort}/5
            <span className="flex gap-0.5" aria-hidden>
              {[1, 2, 3, 4, 5].map((n) => (
                <span key={n} className={`h-2 w-3 rounded-sm ${n <= report.effort ? "bg-red-500" : "bg-neutral-200"}`} />
              ))}
            </span>
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${RISK_TONES[report.mergeRisk] ?? RISK_TONES.medium}`}>
            {report.mergeRisk} merge risk
          </span>
          <span className="ml-auto">
            <CopyButton text={formatReviewMarkdown(report)} label="Copy Markdown" />
          </span>
        </div>
        <p className="mt-2 whitespace-pre-wrap text-sm text-neutral-700">{report.summary}</p>
        <p className="mt-2 text-xs text-neutral-500">
          {report.target} · {new Date(report.createdAt).toLocaleString()} · {report.model} · {report.includedFiles.length}{" "}
          {report.includedFiles.length === 1 ? "file" : "files"} sent · AI output can be wrong, so check each finding.
        </p>
        {report.truncatedFiles.length > 0 && (
          <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
            Not fully reviewed (size limit): {report.truncatedFiles.join(", ")}
          </p>
        )}
      </section>

      {report.walkthrough.length > 0 && (
        <section aria-labelledby="cr-walkthrough" className={card}>
          <h3 id="cr-walkthrough" className={heading}>
            Changed files
          </h3>
          {groupWalkthrough(report.walkthrough).map(([group, files]) => (
            <div key={group} className="mt-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{group}</h4>
              <ul className="mt-1 divide-y divide-neutral-100">
                {files.map((f, i) => (
                  <li key={`${f.file}-${i}`} className="py-1.5">
                    <p className="break-all font-mono text-xs text-neutral-800">{f.file}</p>
                    <p className="text-sm text-neutral-600">{f.summary}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {report.sequence.length > 0 && (
        <section aria-labelledby="cr-sequence" className={card}>
          <h3 id="cr-sequence" className={heading}>
            Sequence flow
          </h3>
          <ol className="mt-3 space-y-1.5">
            {report.sequence.map((step, i) => (
              <li key={i} className="flex flex-wrap items-center gap-1.5 text-sm">
                <span className="w-5 shrink-0 text-xs tabular-nums text-neutral-400">{i + 1}.</span>
                <span className="rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-xs font-medium text-neutral-800">{step.from}</span>
                <ArrowRight className="h-3.5 w-3.5 text-neutral-400" aria-label="to" />
                <span className="rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-xs font-medium text-neutral-800">{step.to}</span>
                <span className="text-neutral-600">{step.action}</span>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-neutral-500">Mermaid</p>
            <CopyButton text={mermaid} label="Copy Mermaid" />
          </div>
          <pre className="mt-1 overflow-x-auto rounded-md bg-neutral-50 p-2.5 font-mono text-xs text-neutral-700">{mermaid}</pre>
        </section>
      )}

      <Findings findings={report.findings} actions={actions} />

      <ReviewChat messages={report.chat ?? []} onAsk={onAsk} />
    </div>
  );
}
