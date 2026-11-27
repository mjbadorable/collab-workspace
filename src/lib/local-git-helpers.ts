// Server-only: read-only access to the fleet's working trees, shared by the local diff and AI review routes.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { FLEET_PATHS } from "@/lib/fleet-paths";

export { isBlockedPath } from "@/lib/blocked-paths";

const run = promisify(execFile);

const TIMEOUT_MS = 8000;
const MAX_UNTRACKED_BYTES = 512 * 1024;
const BINARY_SNIFF_BYTES = 8000;

// Arguments go straight to git, never through a shell. null when git fails (not a repo, no HEAD yet, timeout).
export async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["--no-optional-locks", "-C", cwd, ...args], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// The first candidate folder that is itself the root of a git work tree.
export async function resolveRepoCwd(projectId: string): Promise<string | null> {
  const candidates = FLEET_PATHS[projectId];
  if (!candidates) return null;
  for (const candidate of candidates) {
    const top = await git(candidate, ["rev-parse", "--show-toplevel"]);
    if (top !== null && same(top.trim(), candidate)) return candidate;
  }
  return null;
}

export type Untracked = { kind: "text"; lines: string[] } | { kind: "binary" } | { kind: "too-large" } | { kind: "missing" };

// A regular file inside the repo (never a symlink out of it), read for line counts and the synthetic diff.
export async function readUntracked(root: string, rel: string): Promise<Untracked> {
  try {
    const target = path.resolve(root, rel);
    const stat = await fs.lstat(target);
    if (!stat.isFile()) return { kind: "missing" };
    if (stat.size > MAX_UNTRACKED_BYTES) return { kind: "too-large" };
    const buffer = await fs.readFile(target);
    if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { kind: "binary" };
    const text = buffer.toString("utf8");
    if (text === "") return { kind: "text", lines: [] };
    const lines = text.split(/\r\n|\r|\n/);
    if (lines[lines.length - 1] === "") lines.pop();
    return { kind: "text", lines };
  } catch {
    return { kind: "missing" };
  }
}

export function syntheticAddition(rel: string, content: Untracked): string {
  const header = [`diff --git a/${rel} b/${rel}`, "new file mode 100644"];
  if (content.kind === "binary") return [...header, `Binary file ${rel} not shown`].join("\n");
  if (content.kind === "too-large") return [...header, "File is larger than 512 KB: diff not shown"].join("\n");
  if (content.kind !== "text" || content.lines.length === 0) return header.join("\n");
  return [...header, "--- /dev/null", `+++ b/${rel}`, `@@ -0,0 +1,${content.lines.length} @@`, ...content.lines.map((l) => `+${l}`)].join("\n");
}
