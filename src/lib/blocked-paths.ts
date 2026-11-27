// Repo-relative paths whose contents are never described: secrets and generated folders. Kept free of imports so both
// the server git helpers and the browser-safe review library can use it.
const BLOCKED_DIRS = new Set([".git", "node_modules", ".next", ".vercel", ".turbo"]);

export const isBlockedPath = (rel: string) =>
  rel.split("/").some((part, i, parts) => {
    const lower = part.toLowerCase();
    if (i < parts.length - 1) return BLOCKED_DIRS.has(lower);
    return lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".pem") || lower.endsWith(".key") || lower.endsWith(".pfx");
  });
