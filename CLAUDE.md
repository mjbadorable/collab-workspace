# Collab Workspace (`collab-workspace`) — Project Instructions

## Workflow Framework
- **Active Workflow:** **Workflow B — Surgical Upgrade** (`~/.agents/skills/workflow-b-surgical-upgrade/SKILL.md`).
- **Scope:** Live production app at `https://www.collabworkspace.dev` (Vercel + Cloudflare DNS/SSL + Supabase). Prefer minimal, surgical diffs and regression-first fixes without breaking existing features (`AuthGate`, Realtime Kanban, `CW-1..CW-56`, private GitHub import).

## Code & App Security Guardrails (Layer 1 - Always Active When Coding)
- **Default-Deny Auth (`AuthGate` & Supabase):** Production routes are protected by `AuthGate` (bouncing unauthenticated visitors to `/login`), while localhost preserves local preview mode. Never bypass `AuthGate` in production or expose private workspace data to unauthenticated callers.
- **Server-Side Identity & Scoping (Supabase RLS):** Never trust `userId`, `workspace_id`, or `role` passed from the client alone. Enforce Supabase Row-Level Security (RLS) policies on all tables and derive verified identity via `auth.uid()` / `getUser()`.
- **Strict Input Validation & SSRF Guards:** Validate all Next.js API route inputs server-side (URLs, repo `owner/repo` patterns, tokens). Keep strict host allowlists (`api.github.com`, `raw.githubusercontent.com`) on GitHub routes and SSRF guards on `/api/health-check`.
- **Private Repo & Token Hygiene:** Never put user-supplied GitHub PATs in URL query strings, `localStorage`, or logs (`POST` body only, `Cache-Control: private, no-store` for private/authenticated responses). Keep the server `GITHUB_TOKEN` env fallback restricted to `localhost` unless `GITHUB_TOKEN_ALLOW_REMOTE=true` is explicitly set.
- **Secrets Isolation:** Never hardcode keys or expose server secrets (`SUPABASE_SERVICE_ROLE_KEY`, `GITHUB_TOKEN`, webhook secrets) with `NEXT_PUBLIC_`. Keep `.env.local` git-ignored.
- **Local Dev Binding:** `npm run dev` (and `npm run dev:local`) binds to `127.0.0.1` by default, and `isLocalRequest` disables local-only shortcuts in production/Vercel regardless of the `Host` header. Use `npm run dev:lan` only on a trusted private network for phone testing.
- **Supabase Schema Cache:** When modifying `supabase/projects.sql` or other tables, keep DDL idempotent (`if not exists`) and end with `notify pgrst, 'reload schema';`.

## Security Audit & Fix Triggers
- `/security-audit`: Run the two-pass read-only OWASP & Vibe-Coding security audit (`~/.agents/skills/security-audit/SKILL.md`). Do not modify files during the audit until the remediation plan is approved.
- `/security-fix`: Apply approved fixes using Workflow B (Red-Green TDD + verification gates).

## Verification Gates & Memory Sync
Before committing or claiming completion:
1. `npm run lint` — 0 errors.
2. `npm run build` — all routes compile cleanly with 0 errors.
3. Smoke-check affected routes (`HTTP 200` on local dev server) and confirm no hydration/layout regressions.
4. Keep the Obsidian vault at `C:\Users\MarvinJhayAdorable\Obsidian\My Vault` updated in `Projects/Collab Workspace.md`, `00 Home.md`, and `log.md`.
