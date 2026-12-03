// Server-only: shared request auth, local-dev boundary, per-user rate limiting, and JSON body parsing.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { isLocalhost } from "@/lib/fleet-paths";
import { supabase } from "@/lib/supabase";

const AUTH_TIMEOUT_MS = 5000;
const MAX_LIMITER_KEYS = 10_000;

export const NO_STORE = { "Cache-Control": "private, no-store" };

export const fail = (status: number, code: string, error: string, extra: Record<string, string> = {}) =>
  Response.json({ ok: false, code, error }, { status, headers: { ...NO_STORE, ...extra } });

const PRIVATE_ADVICE =
  "On the free Gemini tier, Google may use submitted prompts to improve its products and human reviewers may read them. " +
  "To allow private code, set REVIEW_PROVIDER_ZERO_RETENTION=true (paid, zero-retention key) or REVIEW_ALLOW_PRIVATE_FREE_TIER=true on the server.";

export const privateBlocked = (reason: string) => fail(403, "private_blocked", `${reason} ${PRIVATE_ADVICE}`);

export const privateAllowed = () => process.env.REVIEW_PROVIDER_ZERO_RETENTION === "true" || process.env.REVIEW_ALLOW_PRIVATE_FREE_TIER === "true";

// Local-only routes and local preview shortcuts are disabled on Vercel and in production builds (unless explicitly
// opted in for a local loopback `next start`), so a spoofed `Host: localhost` header cannot bypass auth on any server.
export function isLocalRequest(request: Request): boolean {
  // Always touch request.headers first so Next.js Cache Components keeps route handlers dynamic.
  const host = request.headers.get("host");
  if (process.env.VERCEL) return false;
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_LOCAL_ROUTES_IN_PROD !== "true") return false;
  return isLocalhost(host);
}

export type VerifiedCaller = { id: string; email: string | null; jwt: string };

export function extractBearerJwt(request: Request): string | null {
  return request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9._-]{1,8192})$/)?.[1] ?? null;
}

export async function verifiedUser(request: Request): Promise<VerifiedCaller | null> {
  const jwt = extractBearerJwt(request);
  if (!jwt || !supabase) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), AUTH_TIMEOUT_MS);
    });
    const result = await Promise.race([supabase.auth.getUser(jwt), expired]);
    if (!result || result.error || !result.data.user?.id) return null;
    return {
      id: result.data.user.id,
      email: result.data.user.email?.toLowerCase() ?? null,
      jwt,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function verifiedUserId(request: Request): Promise<string | null> {
  return (await verifiedUser(request))?.id ?? null;
}

// Creates a request-scoped Supabase client carrying the caller's verified JWT so Postgres RLS evaluates auth.uid().
export function createAuthenticatedSupabase(jwt: string): SupabaseClient<Database> | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey || anonKey.startsWith("PASTE_")) return null;
  return createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
}

// Optional allowlist for AI spend routes: when ALLOWED_REVIEW_EMAILS is set (comma-separated), only those verified
// accounts may invoke Gemini. When unset, any verified account is allowed (keep Supabase signups invite-only).
export function isAllowedReviewEmail(email: string | null): boolean {
  const raw = process.env.ALLOWED_REVIEW_EMAILS?.trim();
  if (!raw) return true;
  if (!email) return false;
  const allowed = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return allowed.length === 0 || allowed.includes(email.toLowerCase());
}

// Per-key sliding-window limiter (in-memory per server instance). Keying by verified user ID stops one caller from
// exhausting another caller's burst quota.
export function burstLimiter(limit: number, windowMs = 60_000): (key?: string) => boolean {
  const buckets = new Map<string, number[]>();
  return (key = "__global__") => {
    const now = Date.now();
    if (buckets.size > MAX_LIMITER_KEYS) {
      for (const [k, stamps] of buckets) {
        while (stamps.length > 0 && now - stamps[0] >= windowMs) stamps.shift();
        if (stamps.length === 0) buckets.delete(k);
      }
    }
    const recent = buckets.get(key) ?? [];
    while (recent.length > 0 && now - recent[0] >= windowMs) recent.shift();
    if (recent.length >= limit) {
      buckets.set(key, recent);
      return true;
    }
    recent.push(now);
    buckets.set(key, recent);
    return false;
  };
}

export type CallerInfo = { local: true; user: VerifiedCaller | null } | { local: false; user: VerifiedCaller };

// Off localhost: requires a verified Supabase session, optional email allowlist, and per-user burst cap.
export async function checkCaller(
  request: Request,
  overLimit: (key?: string) => boolean,
  messages: { signIn: string; tooMany: string; forbidden?: string },
  options: { requireReviewAllowlist?: boolean } = {}
): Promise<CallerInfo | Response> {
  if (isLocalRequest(request)) {
    const user = await verifiedUser(request);
    return { local: true, user };
  }
  const user = await verifiedUser(request);
  if (!user) return fail(401, "unauthorized", messages.signIn);
  if (options.requireReviewAllowlist && !isAllowedReviewEmail(user.email)) {
    return fail(403, "forbidden", messages.forbidden ?? "Your account is not authorized to use AI review on this server.");
  }
  if (overLimit(user.id)) return fail(429, "burst_limit", messages.tooMany, { "Retry-After": "60" });
  return { local: false, user };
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
