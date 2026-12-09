# Collab Workspace — Collaborative DevOps & Engineering Portal (`collab-workspace`)

> **Architecture Style:** Cloud-Ready & Local-First Collaborative DevOps Control Plane  
> **Live Production App:** [https://www.collabworkspace.dev](https://www.collabworkspace.dev)  
> **Stack:** Next.js 16.4 (App Router · Turbopack) · React 19 · TypeScript 5 · Tailwind CSS v4 · Supabase (PostgreSQL · Auth · RLS · Realtime) · React Flow (`@xyflow/react`) · Google Gemini API · Vercel · Cloudflare

---

## Overview

**Collab Workspace (`collab-workspace`)** is a multi-project DevOps control plane built to plan, architect, review, monitor, and manage decoupled software projects from one unified portal.

Instead of coupling sub-projects into a monorepo, the portal acts as an independent **engineering command center**: import any public or private GitHub repository to auto-detect its tech stack, scaffold starter modules and sprint cycles, visualize categorized process flows, run AI-assisted code reviews with cross-device cloud sync, monitor live uptime and latency, and track local working-tree git status across your project fleet.

---

## Screenshots

| Engineering Command Center (`/`) | Project Overview & Live Activity (`/projects/[id]`) |
| :---: | :---: |
| ![Collab Workspace Command Center](docs/screenshots/01-home.png) | ![Collab Workspace Project Overview](docs/screenshots/02-overview.png) |

| AI Code Review & Follow-Up Chat (`/reviews`) | Interactive Process Flowcharts (`/diagrams`) |
| :---: | :---: |
| ![Collab Workspace AI Code Review](docs/screenshots/03-code-review.png) | ![Collab Workspace Flowcharts](docs/screenshots/04-diagrams.png) |

---

## System Architecture & Process Flow

```mermaid
flowchart LR
  U["Developer / Collaborator"] --> UI["Next.js 16 App Router UI (Obsidian Dark & Light)"]
  UI -->|"Local Preview (127.0.0.1)"| LS["Browser localStorage + Sandboxed Local Git/Source APIs"]
  UI -->|"Production AuthGate + Verified JWT"| SB["Supabase (PostgreSQL + RLS + Realtime WebSockets)"]
  UI -->|"POST /api/code-review & /chat"| AI["Google Gemini API (30 KB Diff Cap + Privacy Guard)"]
  UI -->|"GET/POST GitHub APIs"| GH["GitHub REST API (Public & Private PAT Breakdown)"]
  CF["Cloudflare Edge (Full Strict SSL + Bot Fight + WAF)"] --> VC["Vercel Deployment (CSP + HSTS + XFO)"] --> UI
```

---

## Tech Stack & Architecture

| Layer | Technologies Used | Key Responsibilities & Capabilities |
|---|---|---|
| **Frontend & UI** | Next.js `16.4.6` (App Router, Turbopack, Cache Components, Partial Prefetching), React `19.3.0`, TypeScript `5`, Tailwind CSS `v4` (`@tailwindcss/turbopack`), Lucide Icons (`1.61`) | Responsive Obsidian Dark / Light themes, collapsible sidebar rail, global Command Palette (`Ctrl+K`), zero-dependency pure-SVG analytics charts, PWA manifest & offline sentinel |
| **Diagrams & Architecture** | React Flow (`@xyflow/react` `12.12`) | Categorized process flow visualizer (User Flow, System Flow, Backend Flow), interactive step & 4-layer architecture editors, node runbooks, minimap, 1-click Mermaid export |
| **Cloud Backend & Database** | Supabase (`@supabase/supabase-js` `2.118`): PostgreSQL, Auth, Row-Level Security (RLS), Realtime WebSockets & Presence | Verified JWT auth + production `AuthGate`, granular owner/workspace RLS, `SECURITY DEFINER` invite & admin-gated delete RPCs, Realtime Kanban & Team Room broadcast, cloud device handoffs, cloud AI review sync |
| **AI Code Review** | Google Gemini API (`gemini-3.5-flash-lite` default via `REVIEW_MODEL`) | Structured diff & PR/commit reviews (`/api/code-review`), contextual follow-up Q&A chat (`/api/code-review/chat`), 1-click work-item creation & fix-prompt copy, per-user rate caps & `ALLOWED_REVIEW_EMAILS` gate |
| **Local Persistence & Dev Tooling** | Browser `localStorage` (`useSyncExternalStore`), sandboxed local Git & Source APIs | Offline-first local preview mode on `127.0.0.1`, client-side WebP avatar compression, multi-repo fleet git monitor, live diff viewer, sandboxed 1-click push/fetch, Diagnostics Debugger Dock |
| **Hosting, Edge & Security** | Vercel (CI/CD & Edge Caching), Cloudflare (DNS, `Full (strict)` SSL, TLS 1.2+, Always Use HTTPS, Bot Fight Mode, Managed & Custom WAF), Next.js HTTP Security Headers | Production `CSP`, `HSTS`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, IPv4/IPv6 SSRF + DNS-rebinding pinned-IP guard on `/api/health-check`, custom scanner-blocking WAF rules |
| **Testing & Quality** | Node.js built-in test runner (`node:test`), TypeScript (`tsc --noEmit`), ESLint `9` (`eslint-config-next` `16.4.6`) | 125 automated unit & security tests across 7 suites with zero external test framework dependencies |

---

## Key Features

### 1. Multi-Project Control Plane & Fleet Management
- Collapsible desktop sidebar rail (`[`) with movable/pinnable project trees, global Command Palette (`Ctrl+K`), and Dual Environment Switcher (Production vs. Staging/Testing).
- Projects Hub with live search, **All Projects** / **Joined** tabs, completion progress meters, Pokédex Dossier 5-axis technical radar, and Fleet Technology Matrix.

### 2. Plug & Play Public & Private GitHub Import (`/api/github-breakdown`, `/api/github-activity`)
- Paste any public or private GitHub repository URL into **Create project** (or re-run **Re-analyze & Structure from GitHub** in Project Settings).
- Parses `package.json` and `README.md` to detect the frontend/backend tech stack, live URL, description, starter modules, active Cycle 1, and initial Kanban work items.
- Streams live branch metadata, recent commits, pull requests, and deployment statuses with `429` rate-limit reporting and strict JWT gating for remote `GITHUB_TOKEN` usage.

### 3. AI Code Review & Follow-Up Chat (`/projects/[id]/reviews`)
- Reviews either the local working-tree git diff or a remote GitHub PR/commit via `POST /api/code-review` using structured Gemini JSON output (30 KB line-annotated cap).
- **Ask about this review** panel (`POST /api/code-review/chat`) keeps a 20-message thread per saved review with quick prompts and copyable replies.
- Actionable findings: **+ Create Work Item**, **Copy Fix Prompt**, and **Resolve / Dismiss**, synced across devices via Supabase (`supabase/code_reviews.sql`) with local-first write-through.
- Protected by Bearer JWT auth, per-user minute/daily caps, optional `ALLOWED_REVIEW_EMAILS`, `maxOutputTokens`, and public/private code privacy gates.

### 4. Agile Work Items, Cycles, Modules & Analytics
- 3-column Kanban board (**Backlog**, **In Progress**, **Done**) with Supabase Realtime sync, live Presence avatars, drag-and-drop, priority/assignee/label/cycle/blocked filters, inline checklists, blocker dependencies, ticket comments, and CSV/JSON import & export (with CSV formula neutralization).
- Dedicated **Cycles** (with burndown charts), **Modules**, **Team Room** (Realtime chat & scratchpad), **Pomodoro Focus Timer**, **Release Changelog Generator**, and **14-Day Velocity & Hygiene Dashboards** (`/dashboards`).

### 5. Process Flows & System Architecture (`/diagrams`, `/architecture`)
- Interactive React Flow visualizer organized into **User Flow**, **System Flow**, and **Backend Flow**, with custom step editor, node runbook inspector, and 1-click Raw Mermaid export.
- Editable 4-layer System Architecture blueprint and printable/Markdown project telemetry reports.

### 6. Production Health Monitoring, Debugger & Deployment Gate
- `/api/health-check` pings live URLs with a 60-second heartbeat, 12-bar uptime sparkline, and min/avg/max latency telemetry, backed by full IPv4/IPv6 SSRF blocking (`src/lib/ssrf-guard.ts`), pinned-IP DNS-rebinding defense, auth, and rate limiting.
- **Webhook Dispatcher** (`/api/webhook-alert`) sends authenticated Discord/Slack alerts with 12 KB payload caps and rate limits.
- **Diagnostics Debugger Dock** (runtime error & non-OK fetch sentinel) and **Pre-Deployment Verification Gate** scorecard.

### 7. Local Dev Fleet Monitor & Source Inspector (Localhost Only)
- `/api/local-git-status`, `/api/local-git-diff`, `/api/local-git-action`, and `/api/local-source` provide multi-repo git monitoring, live diff inspection, sandboxed file browsing, and 1-click `git push` / `fetch` on your local machine.
- Completely disabled off localhost (`isLocalRequest` rejects production & Vercel regardless of `Host` header), enforces same-origin `Origin` checks on git actions, strips secret env vars before shelling out to `git`, and blocks sensitive files (`.env*`, `.npmrc`, `id_rsa`, `credentials.json`, `service-account*.json`).

### 8. Cloud Device Handoff & Memory Vault (`/api/device-handoff`)
- Packs workspace state and a session memo into a 6-character code or 1-click transfer link (`/?handoff=<code>`) backed by durable **Supabase `device_handoffs`** (`supabase/device_handoffs.sql`) with owner-only RLS (`user_id = auth.uid()`) and in-memory fallback.
- Requires verified Supabase JWT off localhost, enforces per-user rate limits and `Cache-Control: private, no-store`, and automatically excludes/rejects `collab-workspace:webhook:*` secrets from snapshots.

### 9. Defense-in-Depth Security Architecture
- **Edge (Cloudflare):** Proxied `www.collabworkspace.dev`, `Full (strict)` SSL, Always Use HTTPS, Minimum TLS `1.2`, TLS `1.3`, Bot Fight Mode, Managed Free WAF + DDoS L7 rules, and Custom WAF rule (`Block Vulnerability Scanners`) dropping `/.git`, `/.env`, `/.svn`, `/wp-*`, `/phpmyadmin`, `/actuator`, and backup-file probes at the edge.
- **App & Headers (`next.config.ts`):** `AuthGate` (`/login`), strict `CSP`, `HSTS` (`max-age=63072000; includeSubDomains`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `poweredByHeader: false`, and `productionBrowserSourceMaps: false`.
- **Database (`supabase/security_hardening.sql`):** Row-Level Security on all tables, admin-only project soft-delete trigger, URL `CHECK` constraints, hardened `project_workspace`, and `set search_path = ''` on `set_updated_at`.

---

## Project Structure

```text
collab-workspace/
├── next.config.ts                           # Security headers (CSP/HSTS/XFO), Cache Components, Turbopack
├── src/
│   ├── app/                                 # Next.js 16 App Router routes
│   │   ├── api/
│   │   │   ├── code-review/route.ts         # Gemini AI diff/PR code review API
│   │   │   ├── code-review/chat/route.ts    # Follow-up Q&A chat on saved reviews
│   │   │   ├── device-handoff/route.ts      # Authenticated Supabase + fallback handoff vault
│   │   │   ├── github-activity/route.ts     # Live commits, PRs, branches & deployments
│   │   │   ├── github-breakdown/route.ts    # GitHub repo parser, stack & scaffold extractor
│   │   │   ├── health-check/route.ts        # SSRF-guarded, pinned-IP latency pinger
│   │   │   ├── local-git-action/route.ts    # Origin-checked local git push/fetch executor
│   │   │   ├── local-git-diff/route.ts      # Local working-tree & staged diff reader
│   │   │   ├── local-git-status/route.ts    # Local multi-repo fleet git status reader
│   │   │   ├── local-source/route.ts        # Read-only sandboxed local source inspector
│   │   │   └── webhook-alert/route.ts       # Authenticated Discord/Slack webhook relay
│   │   ├── projects/[id]/
│   │   │   ├── architecture/page.tsx        # Editable 4-layer architecture blueprint
│   │   │   ├── cycles/page.tsx              # Sprint cycles & burndown charts
│   │   │   ├── dashboards/page.tsx          # 14-day velocity & hygiene analytics
│   │   │   ├── diagrams/page.tsx            # React Flow categorized process flows
│   │   │   ├── modules/page.tsx             # Feature modules & epics
│   │   │   ├── reviews/page.tsx             # AI Code Review & cloud-synced chat
│   │   │   ├── settings/page.tsx            # Project settings, re-analyze & types
│   │   │   ├── source/page.tsx              # Local source & git diff inspector
│   │   │   ├── work-items/page.tsx          # Realtime Kanban board & list view
│   │   │   └── page.tsx                     # Project Overview & Tech Stack table
│   │   ├── inbox/page.tsx                   # Activity inbox
│   │   ├── login/page.tsx                   # Supabase Auth split-screen login
│   │   ├── settings/page.tsx                # Workspace, profile & member invites
│   │   ├── trash/page.tsx                   # Soft-deleted items recovery
│   │   └── page.tsx                         # Command Center Home dashboard
│   ├── components/                          # Modular React client components
│   └── lib/                                 # Contexts, storage, SSRF/review guards & sync engines
├── supabase/
│   ├── schema.sql                           # Core PostgreSQL schema & RLS policies
│   ├── invite.sql                           # Teammate invitation RPCs
│   ├── projects.sql                         # Multi-project columns migration
│   ├── realtime.sql                         # Realtime publication setup
│   ├── code_reviews.sql                     # Cloud-synced AI code reviews table & RLS
│   ├── device_handoffs.sql                  # Owner-scoped device handoff table & RLS
│   └── security_hardening.sql               # Admin-only delete trigger, URL checks & hardened funcs
├── tests/                                   # 7 node:test suites (125 automated tests)
└── public/                                  # PWA manifest & static assets
```

---

## Roadmap Milestones

All 56 core roadmap items (`CW-1` through `CW-56`) plus post-roadmap engineering upgrades are shipped:

- **Core Platform (`CW-1` – `CW-40`):** Realtime Kanban & Presence, GitHub activity/breakdown, Command Palette (`Ctrl+K`), uptime telemetry & Discord/Slack webhooks, Cycles & Modules, Team Room, burndown & velocity dashboards, Architecture/Flowchart editors, Changelog generator, Pokédex Dossier, and Pomodoro Focus dock.
- **Local Dev & Cloud Sync (`CW-41` – `CW-56`):** Multi-repo Fleet Git Monitor, Cloud Device Handoff & 1-Click Transfer Links, PWA Offline Sentinel, Vercel Edge Caching, Dual Environment Switcher, Sandboxed Local Source & Diff Inspector, Diagnostics Debugger Dock, Pre-Deployment Gate, Movable Projects, and Sandboxed Git Actions.
- **Post-Roadmap Upgrades (Nov – Dec 2026):**
  - Production `AuthGate` & custom domain launch (`https://www.collabworkspace.dev`)
  - Obsidian dark theme, private GitHub repo import, and GitHub stack/module/cycle scaffolder + Project Settings re-analysis
  - Next.js `16.4.6` security upgrade + built-in `node:test` test suite (125 tests)
  - **AI Code Review Phases 1–4:** Gemini review engine, work-item actions, follow-up Q&A chat, and Supabase cross-device cloud sync
  - **Priority 1 Security Hardening + Cloudflare Edge Hardening:** JWT/RLS enforcement on handoffs, full IPv4/IPv6 SSRF + pinned-IP guard on health checks, authenticated rate-limited webhooks & AI reviews, prod `Host`-spoofing protection, Next.js CSP/HSTS/XFO headers, and Cloudflare `Full (strict)` SSL + Bot Fight Mode + Custom WAF

---

## Running Locally

```bash
# 1. Clone repository
git clone https://github.com/mjbadorable/collab-workspace.git
cd collab-workspace

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env.local
# Required for cloud sync / auth (optional for local preview mode):
#   NEXT_PUBLIC_SUPABASE_URL
#   NEXT_PUBLIC_SUPABASE_ANON_KEY
# Optional server-only keys:
#   GEMINI_API_KEY, REVIEW_MODEL, ALLOWED_REVIEW_EMAILS
#   GITHUB_TOKEN (localhost fallback only unless GITHUB_TOKEN_ALLOW_REMOTE=true)

# 4. Start development server (binds 127.0.0.1 by default)
npm run dev

# 5. Run verification gates
npm test          # 125 automated tests (node:test)
npm run lint      # ESLint
npm run build     # Production Next.js Turbopack build
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) in your browser.

> **Phone / LAN testing:** `npm run dev` (and `npm run dev:local`) binds to `127.0.0.1` only so localhost-only routes (Git status/push, Source Inspector) are not exposed on shared Wi-Fi. Use `npm run dev:lan` only on a trusted private network when you need to test from another device.
