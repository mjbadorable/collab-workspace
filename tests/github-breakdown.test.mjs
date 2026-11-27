import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { POST } from "../src/app/api/github-breakdown/route.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
delete process.env.GITHUB_TOKEN;

// Stands in for GitHub: repo metadata plus the two files the route reads.
function fakeGitHub({ name = "demo", isPrivate = false, readme = "", pkg = null } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    const u = String(url);
    if (u.includes("README.md")) return new Response(readme);
    if (u.includes("package.json")) return pkg ? new Response(JSON.stringify(pkg)) : new Response("", { status: 404 });
    return Response.json({ name, description: null, homepage: null, default_branch: "main", language: null, private: isPrivate });
  };
  return calls;
}

async function analyze(body = {}) {
  const res = await POST(
    new Request("http://localhost/api/github-breakdown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/me/demo", ...body }),
    })
  );
  return { res, data: await res.json() };
}

const MODERN = {
  dependencies: {
    next: "16.0.0",
    convex: "^1.0.0",
    "@clerk/nextjs": "^6.0.0",
    zod: "^3.0.0",
    "@techstark/opencv-js": "^4.0.0",
    "@vercel/analytics": "^1.0.0",
    "framer-motion": "^12.0.0",
    "pdf-lib": "^1.0.0",
    jspdf: "^3.0.0",
    "lucide-react": "^1.0.0",
  },
  devDependencies: { vitest: "^3.0.0", "@playwright/test": "^1.0.0" },
};

test("detects the modern stack from package.json", async () => {
  fakeGitHub({ pkg: MODERN, readme: "# Demo" });
  const { data } = await analyze();
  const stacks = `${data.project.frontend_stack} | ${data.project.backend_stack}`;
  for (const label of ["Convex", "Clerk", "Zod", "OpenCV", "Playwright", "Vercel Analytics", "Framer Motion", "pdf-lib", "jsPDF", "Vitest", "Lucide"]) {
    assert.ok(stacks.includes(label), `${label} missing from: ${stacks}`);
  }
  assert.equal(stacks.match(/Vitest/g).length, 1);
});

test("detects the same tools from README prose, without matching ordinary words", async () => {
  fakeGitHub({ readme: "# Demo\n\nBuilt with Convex, Clerk, Zod, OpenCV, Playwright, Vercel Web Analytics, pdf-lib, jsPDF and Lucide." });
  const { data } = await analyze();
  const stacks = `${data.project.frontend_stack} | ${data.project.backend_stack}`;
  for (const label of ["Convex", "Clerk", "Zod", "OpenCV", "Playwright", "Vercel Analytics", "pdf-lib", "jsPDF", "Lucide"]) {
    assert.ok(stacks.includes(label), `${label} missing from: ${stacks}`);
  }

  fakeGitHub({ readme: "# Demo\n\nThe office clerk computes a convex hull by hand." });
  const plain = (await analyze()).data.project;
  assert.doesNotMatch(`${plain.frontend_stack} ${plain.backend_stack}`, /Clerk|Convex/);
});

test("a '#' comment inside a code fence is not the project name", async () => {
  fakeGitHub({ name: "website-portfolio", readme: "Run it:\n\n```bash\nnpm run dev\n# or\nyarn dev\n```\n" });
  const { data } = await analyze();
  assert.equal(data.project.name, "Website Portfolio");
});

test("suggests three layer modules and an active starter cycle", async () => {
  fakeGitHub({ pkg: MODERN });
  const { data } = await analyze();
  assert.deepEqual(data.suggestedModules.map((m) => m.name), ["Frontend & UI", "Backend & Data", "Testing & Verification"]);
  assert.ok(data.suggestedModules.every((m) => m.description && m.icon));
  assert.doesNotMatch(data.suggestedModules[1].description, /Vitest|Playwright/);
  assert.equal(data.suggestedCycle.name, "Cycle 1: Core Build & Verification");
  assert.equal(data.suggestedCycle.status, "active");
  assert.ok(data.suggestedCycle.durationDays > 0);
});

test("always suggests at least two modules", async () => {
  for (const pkg of [null, { dependencies: { react: "19.0.0" } }]) {
    fakeGitHub({ pkg });
    const { data } = await analyze();
    assert.ok(data.suggestedModules.length >= 2 && data.suggestedModules.length <= 3);
  }
});

test("a token goes only to api.github.com, is never echoed, and the response is never shared-cached", async () => {
  const token = "github_pat_0123456789abcdefghij";
  const calls = fakeGitHub({ isPrivate: true, pkg: MODERN });
  const { res, data } = await analyze({ token });
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(data.project.is_public, false);
  assert.ok(calls.length === 3 && calls.every((c) => c.url.startsWith("https://api.github.com/") && c.headers.Authorization === `Bearer ${token}`));
  assert.ok(!JSON.stringify(data).includes(token) && calls.every((c) => !c.url.includes(token)));
});
