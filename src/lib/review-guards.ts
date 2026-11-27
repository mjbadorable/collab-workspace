// Server-only: the request guards shared by the AI review routes, so every route that sends text to the AI provider
// checks callers the same way.
import { isLocalhost } from "@/lib/fleet-paths";
import { supabase } from "@/lib/supabase";

const AUTH_TIMEOUT_MS = 5000;

export const NO_STORE = { "Cache-Control": "private, no-store" };

export const fail = (status: number, code: string, error: string, extra: Record<string, string> = {}) =>
  Response.json({ ok: false, code, error }, { status, headers: { ...NO_STORE, ...extra } });

const PRIVATE_ADVICE =
  "On the free Gemini tier, Google may use submitted prompts to improve its products and human reviewers may read them. " +
  "To allow private code, set REVIEW_PROVIDER_ZERO_RETENTION=true (paid, zero-retention key) or REVIEW_ALLOW_PRIVATE_FREE_TIER=true on the server.";

export const privateBlocked = (reason: string) => fail(403, "private_blocked", `${reason} ${PRIVATE_ADVICE}`);

export const privateAllowed = () => process.env.REVIEW_PROVIDER_ZERO_RETENTION === "true" || process.env.REVIEW_ALLOW_PRIVATE_FREE_TIER === "true";

// Vercel never serves this app as "localhost", so a Host header that says so there is not trusted.
export const isLocalRequest = (request: Request) => !process.env.VERCEL && isLocalhost(request.headers.get("host"));

async function verifiedUserId(request: Request): Promise<string | null> {
  const jwt = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9._-]{1,8192})$/)?.[1];
  if (!jwt || !supabase) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), AUTH_TIMEOUT_MS);
    });
    const result = await Promise.race([supabase.auth.getUser(jwt), expired]);
    return result && !result.error ? (result.data.user?.id ?? null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// In memory, so it is per server instance and resets on a cold start: it slows bursts, but it is not a persistent
// rate limit. Each route makes its own.
export function burstLimiter(limit: number, windowMs = 60_000): () => boolean {
  const recent: number[] = [];
  return () => {
    const now = Date.now();
    while (recent.length > 0 && now - recent[0] >= windowMs) recent.shift();
    if (recent.length >= limit) return true;
    recent.push(now);
    return false;
  };
}

// Off localhost: a verified Supabase session, then the burst cap. Returns the blocking response, or whether the
// caller is local.
export async function checkCaller(
  request: Request,
  overLimit: () => boolean,
  messages: { signIn: string; tooMany: string }
): Promise<{ local: boolean } | Response> {
  if (isLocalRequest(request)) return { local: true };
  if (!(await verifiedUserId(request))) return fail(401, "unauthorized", messages.signIn);
  if (overLimit()) return fail(429, "burst_limit", messages.tooMany, { "Retry-After": "60" });
  return { local: false };
}

// Requiring JSON means another website cannot send this request from a visitor's browser without a CORS preflight.
export async function readJsonBody(request: Request, maxChars: number): Promise<{ body: unknown } | Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail(415, "bad_request", "Send the request as application/json.");
  }
  try {
    const text = await request.text();
    if (text.length > maxChars) return fail(400, "bad_request", "The request is too large.");
    return { body: JSON.parse(text) };
  } catch {
    return fail(400, "bad_request", "Invalid JSON.");
  }
}
