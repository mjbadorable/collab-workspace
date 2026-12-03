import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { burstLimiter, checkCaller, NO_STORE } from "@/lib/review-guards";
import { isPrivateOrReservedIp, validateHealthTarget } from "@/lib/ssrf-guard";

const TIMEOUT_MS = 5000;
const overBurstLimit = burstLimiter(60);

const fail = (status: number) =>
  Response.json({ ok: false, status, latencyMs: 0 }, { status: status === 400 ? 400 : 200, headers: NO_STORE });

// Connects directly to a pre-validated IP address while keeping the original Host header and TLS SNI,
// preventing DNS rebinding TOCTOU between validation and the outbound request.
function probePinned(target: URL, pinnedIp: string): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.protocol === "https:";
    const mod = isHttps ? https : http;
    const family = isIP(pinnedIp);
    const port = target.port ? Number(target.port) : isHttps ? 443 : 80;

    const req = mod.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        headers: {
          Host: target.host,
          "User-Agent": "collab-workspace-health-check",
          Connection: "close",
        },
        // Pin resolution strictly to the IP we already checked against the private/reserved blocklist.
        lookup: (_hostname, options, cb) => {
          const all = typeof options === "object" && options !== null && options.all === true;
          if (all) {
            (cb as unknown as (err: NodeJS.ErrnoException | null, addresses: { address: string; family: number }[]) => void)(null, [
              { address: pinnedIp, family },
            ]);
          } else {
            cb(null, pinnedIp, family);
          }
        },
        ...(isHttps ? { servername: target.hostname } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        res.resume();
        res.destroy();
        resolve({ status });
      }
    );

    req.setTimeout(TIMEOUT_MS, () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function GET(request: Request) {
  const caller = await checkCaller(request, overBurstLimit, {
    signIn: "Sign in to run health checks.",
    tooMany: "Too many health checks in a short time. Wait a minute and try again.",
  });
  if (caller instanceof Response) return caller;

  const raw = new URL(request.url).searchParams.get("url");
  const target = validateHealthTarget(raw);
  if (!target) return fail(400);

  let pinnedIp: string;
  try {
    const host = target.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
    if (addresses.length === 0 || addresses.some(isPrivateOrReservedIp)) return fail(400);
    pinnedIp = addresses[0];
  } catch {
    return Response.json({ ok: false, status: 0, latencyMs: 0 }, { headers: NO_STORE });
  }

  const started = performance.now();
  try {
    const { status } = await probePinned(target, pinnedIp);
    const latencyMs = Math.round(performance.now() - started);
    // Redirects (3xx) still mean the app is answering; redirects are never followed.
    return Response.json({ ok: status > 0 && status < 400, status, latencyMs }, { headers: NO_STORE });
  } catch {
    return Response.json({ ok: false, status: 0, latencyMs: Math.round(performance.now() - started) }, { headers: NO_STORE });
  }
}
