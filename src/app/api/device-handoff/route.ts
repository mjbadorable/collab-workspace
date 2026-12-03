import { burstLimiter, checkCaller, createAuthenticatedSupabase, NO_STORE, type CallerInfo } from "@/lib/review-guards";

// The cloud half of the device handoff: a short-lived locker that holds one signed-in user's workspace snapshot until
// their other device fetches it with the code.
//
// Off localhost, callers must present a verified Supabase JWT and Supabase queries run with that JWT so RLS enforces
// `user_id = auth.uid()` (preventing cross-user reads or anon dumps). On localhost without a session, the in-memory
// vault serves Local Preview Mode without writing unauthenticated rows to Supabase.

const TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 20;
// A snapshot is JSON copied straight out of localStorage, so a few hundred KB is already generous.
const MAX_BODY_BYTES = 2_000_000;
const MAX_DEVICE_NAME = 40;
const MAX_MEMO = 500;
const KEY_PREFIX = "collab-workspace:";
// Webhook URLs carry secret tokens; they must never leave the browser in a handoff snapshot.
const BLOCKED_KEY_PREFIXES = ["collab-workspace:webhook:"];
const SNAPSHOT_VERSION = 1;

// No I, O, 0 or 1: a code gets read out loud or typed on a phone.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;

const overPushLimit = burstLimiter(10, 60_000);
const overPullLimit = burstLimiter(30, 60_000);
const overBurnLimit = burstLimiter(20, 60_000);

// Failed code guesses are tracked per verified user ID off localhost (or local fallback in dev).
const LOOKUP_WINDOW_MS = 10 * 60_000;
const MAX_FAILED_LOOKUPS = 30;

type Snapshot = {
  version: number;
  device: string;
  memo: string;
  createdAt: string;
  keysCount: number;
  data: Record<string, string>;
};

type Entry = { snapshot: Snapshot; expiresAt: number; ownerId: string | null };

const vault = new Map<string, Entry>();
const failedLookups = new Map<string, { count: number; resetAt: number }>();

const fail = (error: string, status = 200) => Response.json({ ok: false, error }, { status, headers: NO_STORE });

function sweep(now: number) {
  for (const [code, entry] of vault) if (entry.expiresAt <= now) vault.delete(code);
  for (const [key, hits] of failedLookups) if (hits.resetAt <= now) failedLookups.delete(key);
}

const lookupKey = (caller: CallerInfo) => caller.user?.id ?? "local";

function tooManyLookups(key: string, now: number): boolean {
  const hits = failedLookups.get(key);
  return hits !== undefined && hits.resetAt > now && hits.count >= MAX_FAILED_LOOKUPS;
}

function noteFailedLookup(key: string, now: number) {
  const hits = failedLookups.get(key);
  if (hits && hits.resetAt > now) hits.count += 1;
  else failedLookups.set(key, { count: 1, resetAt: now + LOOKUP_WINDOW_MS });
}

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let code = "";
  for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
  return vault.has(code) ? newCode() : code;
}

const isAllowedKey = (key: string) =>
  key.startsWith(KEY_PREFIX) && !BLOCKED_KEY_PREFIXES.some((blocked) => key.startsWith(blocked));

// Rejects anything that is not this app's own snapshot (and blocks webhook secret keys).
function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const s = value as Partial<Snapshot>;
  return (
    s.version === SNAPSHOT_VERSION &&
    typeof s.device === "string" &&
    s.device.length <= MAX_DEVICE_NAME &&
    typeof s.memo === "string" &&
    s.memo.length <= MAX_MEMO &&
    typeof s.createdAt === "string" &&
    s.createdAt.length <= 40 &&
    typeof s.keysCount === "number" &&
    typeof s.data === "object" &&
    s.data !== null &&
    !Array.isArray(s.data) &&
    Object.entries(s.data).every(([key, v]) => isAllowedKey(key) && typeof v === "string")
  );
}

// Push: store a snapshot and hand back the code to type on the other device.
export async function POST(request: Request) {
  const caller = await checkCaller(request, overPushLimit, {
    signIn: "Sign in to push a device handoff.",
    tooMany: "Too many handoff pushes in a short time. Wait a minute and try again.",
  });
  if (caller instanceof Response) return caller;

  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail("Send the snapshot as application/json.", 415);
  }

  const now = Date.now();
  sweep(now);

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return fail("That workspace snapshot is too large to hand off through the cloud. Use the .json download instead.", 413);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("Send a JSON snapshot.", 400);
  }
  if (!isSnapshot(parsed)) return fail("That is not a valid Collab Workspace handoff snapshot.", 400);

  if (vault.size >= MAX_ENTRIES) {
    const oldest = [...vault.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
    if (oldest) vault.delete(oldest[0]);
  }

  const code = newCode();
  const expiresAt = now + TTL_MS;
  const ownerId = caller.user?.id ?? null;

  if (caller.user) {
    const db = createAuthenticatedSupabase(caller.user.jwt);
    if (db) {
      try {
        await db.from("device_handoffs").insert({
          code,
          user_id: caller.user.id,
          snapshot: parsed,
          memo: parsed.memo || null,
          source_device: parsed.device || null,
          expires_at: new Date(expiresAt).toISOString(),
        });
      } catch {
        // Graceful fallback to memory vault
      }
    }
  }
  vault.set(code, { snapshot: parsed, expiresAt, ownerId });
  return Response.json({ ok: true, code, expiresAt }, { headers: NO_STORE });
}

// Pull: hand the snapshot to the receiving device.
export async function GET(request: Request) {
  const caller = await checkCaller(request, overPullLimit, {
    signIn: "Sign in to pull a device handoff.",
    tooMany: "Too many handoff requests in a short time. Wait a minute and try again.",
  });
  if (caller instanceof Response) return caller;

  const now = Date.now();
  sweep(now);

  const key = lookupKey(caller);
  if (tooManyLookups(key, now)) return fail("Too many wrong codes. Wait a few minutes and try again.", 429);

  const code = new URL(request.url).searchParams.get("code")?.toUpperCase() ?? "";
  if (!CODE_PATTERN.test(code)) return fail(`A handoff code is ${CODE_LENGTH} characters.`, 400);

  if (caller.user) {
    const db = createAuthenticatedSupabase(caller.user.jwt);
    if (db) {
      try {
        const { data } = await db
          .from("device_handoffs")
          .select("snapshot, expires_at")
          .eq("code", code)
          .gt("expires_at", new Date(now).toISOString())
          .maybeSingle();

        if (data && isSnapshot(data.snapshot)) {
          return Response.json(
            {
              ok: true,
              snapshot: data.snapshot,
              expiresAt: new Date(data.expires_at).getTime(),
            },
            { headers: NO_STORE }
          );
        }
      } catch {
        // Fall through to memory lookup
      }
    }
  }

  const entry = vault.get(code);
  const ownerMatches = entry !== undefined && (entry.ownerId === null ? caller.local : entry.ownerId === caller.user?.id);
  if (!entry || !ownerMatches) {
    noteFailedLookup(key, now);
    return fail("No handoff is waiting under that code. It may have expired, already been collected, or the server restarted.", 404);
  }
  return Response.json({ ok: true, snapshot: entry.snapshot, expiresAt: entry.expiresAt }, { headers: NO_STORE });
}

// Burn: called by the receiving device once the snapshot is safely restored.
export async function DELETE(request: Request) {
  const caller = await checkCaller(request, overBurnLimit, {
    signIn: "Sign in to clear a device handoff.",
    tooMany: "Too many handoff requests in a short time. Wait a minute and try again.",
  });
  if (caller instanceof Response) return caller;

  const now = Date.now();
  sweep(now);

  const code = new URL(request.url).searchParams.get("code")?.toUpperCase() ?? "";
  if (!CODE_PATTERN.test(code)) return fail(`A handoff code is ${CODE_LENGTH} characters.`, 400);
  let removed = false;
  if (caller.user) {
    const db = createAuthenticatedSupabase(caller.user.jwt);
    if (db) {
      try {
        const { data } = await db.from("device_handoffs").delete().eq("code", code).select("code");
        removed = (data?.length ?? 0) > 0;
      } catch {
        // The memory vault below is still checked.
      }
    }
  }
  const entry = vault.get(code);
  const canDeleteLocal = entry !== undefined && (entry.ownerId === null ? caller.local : entry.ownerId === caller.user?.id);
  const localRemoved = canDeleteLocal ? vault.delete(code) : false;
  return Response.json({ ok: localRemoved || removed }, { headers: NO_STORE });
}
