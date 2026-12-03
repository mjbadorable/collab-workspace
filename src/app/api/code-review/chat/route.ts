import { aiReviewKeyError, runAiReviewChat } from "@/lib/ai-review-provider";
import { MAX_CHAT_CONTEXT_BYTES, MAX_CHAT_QUESTION_CHARS } from "@/lib/code-review";
import { burstLimiter, checkCaller, fail, NO_STORE, privateAllowed, privateBlocked, readJsonBody } from "@/lib/review-guards";

// Worst case: sign-in check (5s) + AI (30s).
export const maxDuration = 60;

// The context is at most 20 KB of UTF-8; JSON escaping can grow it, so the raw body gets some headroom.
const MAX_BODY_CHARS = 32_000;
// Questions are cheaper than reviews, so the cap is looser; per-user minute burst + daily cap.
const overMinuteLimit = burstLimiter(10, 60_000);
const overDailyLimit = burstLimiter(100, 86_400_000);
const overBurstLimit = (key?: string) => overMinuteLimit(key) || overDailyLimit(key);

const utf8 = new TextEncoder();

type ChatRequest = { context: string; question: string; isPublic?: boolean };

// A string is the reason the body was rejected. Only the listed fields are ever read.
function parseBody(body: unknown): ChatRequest | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "Expected a JSON object.";
  const { context, question, isPublic } = body as Record<string, unknown>;
  if (isPublic !== undefined && typeof isPublic !== "boolean") return "isPublic must be true or false.";
  if (typeof question !== "string" || !question.trim()) return "Type a question.";
  if (question.trim().length > MAX_CHAT_QUESTION_CHARS) return `Keep the question under ${MAX_CHAT_QUESTION_CHARS} characters.`;
  if (typeof context !== "string" || !context.trim()) return "The review context is missing.";
  const q = question.trim();
  if (utf8.encode(context).length + utf8.encode(q).length > MAX_CHAT_CONTEXT_BYTES) return "The review context is too large.";
  return { context, question: q, isPublic };
}

async function answer(request: Request): Promise<Response> {
  const caller = await checkCaller(
    request,
    overBurstLimit,
    {
      signIn: "Sign in to ask about a review.",
      tooMany: "Too many questions in a short time. Wait a minute and try again.",
    },
    { requireReviewAllowlist: true }
  );
  if (caller instanceof Response) return caller;
  const read = await readJsonBody(request, MAX_BODY_CHARS);
  if (read instanceof Response) return read;
  const input = parseBody(read.body);
  if (typeof input === "string") return fail(400, "bad_request", input);

  // The review lives in the browser, so the server cannot look its project up: the project must say it is public.
  if (!privateAllowed() && input.isPublic !== true) {
    return privateBlocked("This project is not marked public, so its review is not sent to the AI provider.");
  }
  const keyError = aiReviewKeyError();
  if (keyError) return fail(keyError.status, keyError.code, keyError.error);

  const result = await runAiReviewChat({ context: input.context, question: input.question });
  if (!result.ok) return fail(result.status, result.code, result.error);
  return Response.json({ ok: true, reply: result.reply, model: result.model }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  try {
    return await answer(request);
  } catch {
    return fail(500, "server_error", "The question could not be answered.");
  }
}
