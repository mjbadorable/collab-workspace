import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake-project.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";

const { isPrivateOrReservedIp, validateHealthTarget } = await import("../src/lib/ssrf-guard.ts");
const { burstLimiter, isAllowedReviewEmail, isLocalRequest } = await import("../src/lib/review-guards.ts");
const { csvField } = await import("../src/lib/import-export.ts");
const { safeHttpUrl } = await import("../src/lib/safe-url.ts");
const { GET: healthGet } = await import("../src/app/api/health-check/route.ts");
const { POST: webhookPost } = await import("../src/app/api/webhook-alert/route.ts");
const { GET: handoffGet, POST: handoffPost, DELETE: handoffDelete } = await import("../src/app/api/device-handoff/route.ts");
const { POST: gitActionPost } = await import("../src/app/api/local-git-action/route.ts");
const { GET: gitDiffGet } = await import("../src/app/api/local-git-diff/route.ts");
const { GET: gitStatusGet } = await import("../src/app/api/local-git-status/route.ts");
const { GET: localSourceGet } = await import("../src/app/api/local-source/route.ts");
const { GET: githubActivityGet } = await import("../src/app/api/github-activity/route.ts");
const { POST: githubBreakdownPost } = await import("../src/app/api/github-breakdown/route.ts");
const { default: nextConfig } = await import("../next.config.ts");

const realFetch = globalThis.fetch;
const origNodeEnv = process.env.NODE_ENV;

const USER_A_JWT = "jwt.user.a";
const USER_B_JWT = "jwt.user.b";
const SERVER_GH_TOKEN = "ghp_secretServerTokenForTests000000";

let fetchCalls = [];

function installAuthFetch() {
  fetchCalls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url ?? input);
    const headers = Object.fromEntries(new Headers(init.headers ?? input?.headers));
    fetchCalls.push({ url, headers, method: init.method ?? "GET" });
    if (url.startsWith("https://fake-project.supabase.co/auth/v1/user")) {
      if (headers.authorization === `Bearer ${USER_A_JWT}`) {
        return Response.json({ id: "user-a", aud: "authenticated", email: "alice@example.com" });
      }
      if (headers.authorization === `Bearer ${USER_B_JWT}`) {
        return Response.json({ id: "user-b", aud: "authenticated", email: "bob@example.com" });
      }
      return Response.json({ msg: "invalid JWT" }, { status: 401 });
    }
    if (url.startsWith("https://fake-project.supabase.co/rest/v1/device_handoffs")) {
      return Response.json([], { status: 200 });
    }
    if (url.startsWith("https://api.github.com/")) {
      return Response.json({ default_branch: "main", stargazers_count: 1, forks_count: 0, open_issues_count: 0, homepage: null, name: "demo", description: null, private: false });
    }
    if (url.startsWith("https://raw.githubusercontent.com/")) {
      return new Response("", { status: 404 });
    }
    throw new Error(`unexpected fetch in security test: ${url}`);
  };
}

beforeEach(() => {
  installAuthFetch();
  delete process.env.VERCEL;
  delete process.env.ALLOW_LOCAL_ROUTES_IN_PROD;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_TOKEN_ALLOW_REMOTE;
  delete process.env.ALLOWED_REVIEW_EMAILS;
  process.env.NODE_ENV = origNodeEnv;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.NODE_ENV = origNodeEnv;
});

describe("SSRF guard (IPv4, IPv6, IPv4-mapped hex/dotted, ports)", () => {
  it("blocks private/reserved IPv4, IPv6, IPv4-mapped hex, NAT64, link-local, and 6to4 private addresses", () => {
    const blocked = [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.0.0.1",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::ffff:a00:1",
      "::ffff:c0a8:101",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe90::1",
      "febf::1",
      "64:ff9b::127.0.0.1",
      "64:ff9b::7f00:1",
      "2001:db8::1",
      "2002:7f00:0001::1",
      "ff02::1",
      "not-an-ip",
    ];
    for (const ip of blocked) {
      assert.equal(isPrivateOrReservedIp(ip), true, `expected blocked: ${ip}`);
    }
  });

  it("allows public unicast IPv4 and IPv6 addresses", () => {
    for (const ip of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
      assert.equal(isPrivateOrReservedIp(ip), false, `expected allowed: ${ip}`);
    }
  });

  it("rejects non-http(s), credentials, and non-80/443 ports", () => {
    assert.equal(validateHealthTarget("ftp://example.com"), null);
    assert.equal(validateHealthTarget("https://user:pass@example.com"), null);
    assert.equal(validateHealthTarget("https://example.com:8443/"), null);
    assert.equal(validateHealthTarget("http://example.com:6379/"), null);
    assert.ok(validateHealthTarget("https://www.collabworkspace.dev/login"));
    assert.ok(validateHealthTarget("https://www.collabworkspace.dev:443/"));
  });
});

describe("/api/health-check auth & SSRF route guards", () => {
  it("requires a verified JWT off localhost and rejects spoofed Host: localhost in production", async () => {
    process.env.NODE_ENV = "production";
    const res = await healthGet(new Request("https://www.collabworkspace.dev/api/health-check?url=https://example.com", { headers: { host: "localhost:3000" } }));
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });

  it("rejects IPv4-mapped IPv6 loopback and non-standard ports with 400", async () => {
    const res1 = await healthGet(new Request("http://localhost/api/health-check?url=http://[::ffff:127.0.0.1]/", { headers: { host: "localhost:3000" } }));
    assert.equal(res1.status, 400);
    const res2 = await healthGet(new Request("http://localhost/api/health-check?url=https://example.com:8443/", { headers: { host: "localhost:3000" } }));
    assert.equal(res2.status, 400);
  });
});

describe("/api/webhook-alert auth & body limits", () => {
  it("requires a verified JWT off localhost and blocks spoofed Host: localhost in production", async () => {
    process.env.NODE_ENV = "production";
    const res = await webhookPost(
      new Request("https://www.collabworkspace.dev/api/webhook-alert", {
        method: "POST",
        headers: { host: "localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ webhookUrl: "https://hooks.slack.com/services/a/b/c", projectName: "p", title: "t", message: "m" }),
      })
    );
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });

  it("rejects non-JSON content types and oversized bodies", async () => {
    const r1 = await webhookPost(new Request("http://localhost/api/webhook-alert", { method: "POST", headers: { host: "localhost:3000", "content-type": "text/plain" }, body: "{}" }));
    assert.equal(r1.status, 415);
    const r2 = await webhookPost(
      new Request("http://localhost/api/webhook-alert", {
        method: "POST",
        headers: { host: "localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ webhookUrl: "https://hooks.slack.com/services/a/b/c", projectName: "p", title: "t", message: "x".repeat(15_000) }),
      })
    );
    assert.equal(r2.status, 400);
  });
});

describe("/api/device-handoff auth, secret exclusion, and owner isolation", () => {
  const validSnapshot = (extraData = {}) => ({
    version: 1,
    device: "Laptop",
    memo: "Paused on PR",
    createdAt: "2026-12-03T00:00:00.000Z",
    keysCount: 1,
    data: { "collab-workspace:projects": "[]", ...extraData },
  });

  it("requires auth off localhost on POST, GET, and DELETE", async () => {
    process.env.NODE_ENV = "production";
    const rPost = await handoffPost(new Request("https://www.collabworkspace.dev/api/device-handoff", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(validSnapshot()) }));
    const rGet = await handoffGet(new Request("https://www.collabworkspace.dev/api/device-handoff?code=ABCDEF", { headers: { host: "localhost:3000" } }));
    const rDel = await handoffDelete(new Request("https://www.collabworkspace.dev/api/device-handoff?code=ABCDEF", { method: "DELETE", headers: { host: "localhost:3000" } }));
    assert.equal(rPost.status, 401);
    assert.equal(rGet.status, 401);
    assert.equal(rDel.status, 401);
    assert.equal(rPost.headers.get("cache-control"), "private, no-store");
  });

  it("rejects snapshots containing webhook secret keys", async () => {
    const res = await handoffPost(
      new Request("http://localhost/api/device-handoff", {
        method: "POST",
        headers: { host: "localhost:3000", "content-type": "application/json" },
        body: JSON.stringify(validSnapshot({ "collab-workspace:webhook:proj-1": "https://discord.com/api/webhooks/1/secret" })),
      })
    );
    assert.equal(res.status, 400);
  });

  it("isolates handoff codes between different authenticated users", async () => {
    process.env.NODE_ENV = "production";
    const pushed = await handoffPost(
      new Request("https://www.collabworkspace.dev/api/device-handoff", {
        method: "POST",
        headers: { host: "www.collabworkspace.dev", "content-type": "application/json", authorization: `Bearer ${USER_A_JWT}` },
        body: JSON.stringify(validSnapshot()),
      })
    );
    assert.equal(pushed.status, 200);
    const { code } = await pushed.json();

    // User B cannot pull or burn User A's handoff code
    const pullB = await handoffGet(
      new Request(`https://www.collabworkspace.dev/api/device-handoff?code=${code}`, {
        headers: { host: "www.collabworkspace.dev", authorization: `Bearer ${USER_B_JWT}` },
      })
    );
    assert.equal(pullB.status, 404);

    const delB = await handoffDelete(
      new Request(`https://www.collabworkspace.dev/api/device-handoff?code=${code}`, {
        method: "DELETE",
        headers: { host: "www.collabworkspace.dev", authorization: `Bearer ${USER_B_JWT}` },
      })
    );
    assert.equal((await delB.json()).ok, false);

    // User A can still pull and burn their own handoff code
    const pullA = await handoffGet(
      new Request(`https://www.collabworkspace.dev/api/device-handoff?code=${code}`, {
        headers: { host: "www.collabworkspace.dev", authorization: `Bearer ${USER_A_JWT}` },
      })
    );
    assert.equal(pullA.status, 200);
    assert.equal(pullA.headers.get("cache-control"), "private, no-store");

    const delA = await handoffDelete(
      new Request(`https://www.collabworkspace.dev/api/device-handoff?code=${code}`, {
        method: "DELETE",
        headers: { host: "www.collabworkspace.dev", authorization: `Bearer ${USER_A_JWT}` },
      })
    );
    assert.equal((await delA.json()).ok, true);
  });
});

describe("Local-only routes & GITHUB_TOKEN guards", () => {
  it("never treats Host: localhost as local in production or on Vercel", () => {
    process.env.NODE_ENV = "production";
    assert.equal(isLocalRequest(new Request("https://example.com", { headers: { host: "localhost:3000" } })), false);
    process.env.NODE_ENV = "development";
    process.env.VERCEL = "1";
    assert.equal(isLocalRequest(new Request("https://example.com", { headers: { host: "localhost:3000" } })), false);
  });

  it("blocks all local routes in production even with spoofed Host: localhost", async () => {
    process.env.NODE_ENV = "production";
    const h = { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json" };
    assert.equal((await gitActionPost(new Request("http://localhost/api/local-git-action", { method: "POST", headers: h, body: JSON.stringify({ project: "collab-workspace", action: "fetch" }) }))).status, 403);
    assert.equal((await (await gitDiffGet(new Request("http://localhost/api/local-git-diff", { headers: { host: "localhost:3000" } }))).json()).isLocal, false);
    assert.equal((await (await gitStatusGet(new Request("http://localhost/api/local-git-status", { headers: { host: "localhost:3000" } }))).json()).isLocal, false);
    assert.equal((await (await localSourceGet(new Request("http://localhost/api/local-source", { headers: { host: "localhost:3000" } }))).json()).isLocal, false);
  });

  it("rejects local-git-action when Origin header is missing", async () => {
    const res = await gitActionPost(
      new Request("http://localhost/api/local-git-action", {
        method: "POST",
        headers: { host: "localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ project: "collab-workspace", action: "fetch" }),
      })
    );
    assert.equal(res.status, 403);
  });

  it("rejects dot-segment repo paths and never attaches server GITHUB_TOKEN for unauthenticated production callers", async () => {
    process.env.NODE_ENV = "production";
    process.env.GITHUB_TOKEN = SERVER_GH_TOKEN;
    process.env.GITHUB_TOKEN_ALLOW_REMOTE = "true";

    assert.equal((await githubActivityGet(new Request("https://www.collabworkspace.dev/api/github-activity?url=https://github.com/acme/.."))).status, 400);
    assert.equal(
      (await githubBreakdownPost(new Request("https://www.collabworkspace.dev/api/github-breakdown", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://github.com/../repo" }) }))).status,
      400
    );

    // Unauthenticated production request (even with spoofed Host: localhost) must NOT send SERVER_GH_TOKEN
    await githubActivityGet(new Request("https://www.collabworkspace.dev/api/github-activity?url=https://github.com/acme/demo", { headers: { host: "localhost:3000" } }));
    const ghCalls = fetchCalls.filter((c) => c.url.startsWith("https://api.github.com/"));
    assert.ok(ghCalls.length > 0);
    assert.ok(ghCalls.every((c) => !c.headers.authorization));

    // Authenticated production request WITH GITHUB_TOKEN_ALLOW_REMOTE=true is allowed to use SERVER_GH_TOKEN
    fetchCalls = [];
    await githubActivityGet(
      new Request("https://www.collabworkspace.dev/api/github-activity?url=https://github.com/acme/demo", {
        headers: { host: "www.collabworkspace.dev", authorization: `Bearer ${USER_A_JWT}` },
      })
    );
    const authedCalls = fetchCalls.filter((c) => c.url.startsWith("https://api.github.com/"));
    assert.ok(authedCalls.length > 0 && authedCalls.every((c) => c.headers.authorization === `Bearer ${SERVER_GH_TOKEN}`));
  });
});

describe("Per-user rate limits, allowlist, CSV neutralization, safeHttpUrl, and Next.js headers", () => {
  it("isolates burstLimiter quotas per user key", () => {
    const over = burstLimiter(2, 60_000);
    assert.equal(over("user-a"), false);
    assert.equal(over("user-a"), false);
    assert.equal(over("user-a"), true);
    // User B is unaffected by User A hitting the limit
    assert.equal(over("user-b"), false);
  });

  it("enforces ALLOWED_REVIEW_EMAILS when configured", () => {
    assert.equal(isAllowedReviewEmail("anyone@example.com"), true);
    process.env.ALLOWED_REVIEW_EMAILS = "Alice@Example.com, teammate@example.com";
    assert.equal(isAllowedReviewEmail("alice@example.com"), true);
    assert.equal(isAllowedReviewEmail("stranger@example.com"), false);
    assert.equal(isAllowedReviewEmail(null), false);
  });

  it("neutralizes spreadsheet formula triggers in csvField", () => {
    assert.equal(csvField("=SUM(A1:A2)"), "'=SUM(A1:A2)");
    assert.equal(csvField("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
    assert.equal(csvField("-1+1"), "'-1+1");
    assert.equal(csvField("@HYPERLINK(\"x\")"), "\"'@HYPERLINK(\"\"x\"\")\"");
    assert.equal(csvField(" =1+1"), "' =1+1");
    assert.equal(csvField("Normal task"), "Normal task");
  });

  it("blocks non-http(s) URLs in safeHttpUrl", () => {
    assert.equal(safeHttpUrl("javascript:alert(1)"), null);
    assert.equal(safeHttpUrl("data:text/html,<svg>"), null);
    assert.equal(safeHttpUrl("vbscript:msgbox(1)"), null);
    assert.equal(safeHttpUrl("https://github.com/acme/demo"), "https://github.com/acme/demo");
  });

  it("configures Next.js security headers and disables X-Powered-By and prod sourcemaps", async () => {
    assert.equal(nextConfig.poweredByHeader, false);
    assert.equal(nextConfig.productionBrowserSourceMaps, false);
    const rules = await nextConfig.headers();
    const map = Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
    assert.equal(map["X-Frame-Options"], "DENY");
    assert.equal(map["X-Content-Type-Options"], "nosniff");
    assert.match(map["Content-Security-Policy"], /frame-ancestors 'none'/);
    assert.match(map["Content-Security-Policy"], /object-src 'none'/);
  });
});
