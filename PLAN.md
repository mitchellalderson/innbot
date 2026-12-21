# innbot: build plan

Rebuild of tern (see `inngest-rebuild-feature-spec.md`) on Inngest Agents (`inngest@4.28.1`,
`inngest/experimental/agents`) and Inngest Sandboxes. Showcase: a **marketing agent team** that
scans social media and websites and runs routines that build positioning and audience insight.

Vendored docs for every session: `docs/vendor/inngest/*.md`.

## Changes from the spec

1. **Inngest branding.** `design-system/` (tokens, Tailwind preset, DESIGN.md, preview) replaces
   spec §15's palette. Spec principles (§6) stay.
2. **Inngest Agents powers every feature.** Runs, threads, inboxes, the model loop, sub-agents,
   routines and approvals are Inngest functions and steps. No hand-written agent loop.
3. **Connectors are Lua, run in Inngest Sandboxes.** Spec §3 "agent-built tools" become Lua
   tool packages executed in a sandbox. Credentials never enter the sandbox.
4. **Marketing first.** Seeded starters, connectors and routine templates target the marketing use case.

## Architecture

```
apps/server   Node + Hono. REST API (/api/*), Inngest Connect worker (or /api/inngest with INNGEST_TRANSPORT=serve),
              live events over Inngest Realtime (token at /api/live/token).
              Owns all state in Postgres (Drizzle; PGlite file DB locally, DATABASE_URL in prod).
apps/web      React + Vite + Tailwind (design-system preset). Desktop-first 3-column layout.
              Holds no state: everything comes from the API + Realtime.
packages/shared      Zod schemas + TS types for the API contract and live events.
packages/connectors  Lua runtime: harness, http bridge, package validation, sandbox driver.
design-system/       Tokens and component rules.
```

### Why the app keeps its own database
Inngest threads hold the model history but **cannot be read from outside a run** (by design). The
UI needs channels, posts, work cards, approvals, routines and the ledger, so the server records
them as runs progress (from `onTurn` and tool wrappers) and pushes them over Inngest Realtime.

### Mapping product concepts to Inngest Agents

| Product | Inngest |
|---|---|
| User-made agents (dynamic) | One `agents.agent({ id: "worker" })` definition. `model`, `system`, `tools`, `sandboxes` are **per-run functions** that load the agent's frozen config version from the DB (spec rule 3). |
| Conversation | A thread. `thread: (event) => event.data.conversationId`. History, compaction and resume come from the thread. |
| Send while working | Inbox: messages land in the next model call. |
| Run | One agent run; the handler records turns via `onTurn` and posts the final answer. |
| Sub-agents and hand-offs | Our `delegate` / `spawn_subagent` tools (`tool.group`) call `worker.start({...}, { thread }).result()`; parallel tool calls fan out. Limits, depth and ceilings are checked in the tool. Reach only narrows. |
| Agent roster | A briefing built per run from the DB (capped at 12, ranked by fit). Built-in discovery stays on for static agents only. |
| Approvals | Effect-aware tool wrapper: `step.waitForEvent("innbot/approval.answered", 2m)`; on timeout the write goes to the outbox and the run carries on. |
| Taint | Untrusted tools (`untrusted: true`) mark the run; recorded on run and post rows. |
| Routines | One `routine-scheduler` cron (every minute) sends `innbot/routine.fire` with idempotency `routineId:slot`. Each routine has its own private conversation (thread). Results post to a channel. Quiet hours hold delivery, not the run. |
| Waits | `step.waitForEvent` / `step.sleep` in a `wait` function, then a message into the same thread. |
| Web reading | `web_read` tool: a separate no-tools model call returns structured data (doesn't taint); free text on request (taints). |
| Lua connectors | Tool `connector_call` (`tool.group`): `step.sandbox.create` (name per package hash), writes the Lua harness and package, runs `lua run.lua <tool> <json>` with a **shim** `innbot-http` whose handler runs on our host: it checks declared hosts, attaches credentials, rate-limits and redacts. |
| Models | `anthropic()` plus an OpenAI-compatible `agentModel()` adapter; fallback chain wraps both. |

### Lua connector sandbox
- Image: Inngest base (Debian). `setup` installs `lua5.4` once; a snapshot is reused after that.
- Harness (written by `setup`): `json.lua` (pure Lua), `innbot.lua` (`http.request` → `io.popen("innbot-http")` shim, `storage`, `log`), `run.lua` dispatcher.
- A package is `manifest.json` (hosts, credentials and how they attach, rate limit, tools with effect, untrusted flag, idempotent flag, moves-money flag, inputs) plus `tools/*.lua`. Its content hash is what the user approves (spec §3.2).
- Dev fallback: when sandboxes are unavailable (Dev Server, no Pro plan) the same harness runs in-process via `wasmoon` (Lua 5.4 in WASM) using the same http bridge. The UI shows which driver ran.

### Marketing showcase (seeded)
- Agents: **Home** (default), **Scout** (social listening), **Researcher** (websites and competitors),
  **Strategist** (positioning), **Analyst** (audience and user data).
- Lua connectors: Hacker News (Algolia, no auth), Reddit (public JSON), RSS/Atom, X (bearer; optional), plus a "build your own" flow.
- Channel `#marketing` with Strategist as lead and agent-to-agent wakes on.
- Routines: daily social listening digest (Scout), weekly competitor scan (Researcher, fans out per competitor), weekly positioning update (Strategist, `@mentions` Analyst).
- Outputs kept as shared memories plus a "Positioning brief" and "Audience insights" doc per workspace.

## MVP scope (first milestone)
Must work end to end: agents CRUD (name-only creation, starters), Home/DMs/topic channels, mentions and the lead
answering, streaming runs with work cards, send-while-working, sub-agents and hand-offs, approvals and outbox,
taint, Lua connectors in sandboxes (create, test, activate), routines (repeating and once) posting to channels,
memory, secrets (write-only), Tasks page, activity ledger (hash chain), and the marketing seed.
Stubbed (UI and API present, minimal logic): webhooks, bundles, MCP servers,
paired devices, code mode, skills auto-offer, security audit.

## Out of scope for this project
- **Telegram and all chat gateways** (spec §5.6, §2.6 "chat gateways", §4.1 "sent to a chat target"):
  not built, not stubbed. Routines post to channels only; "Also send to" stays hidden.

## Accounts and orgs with Clerk
Research and decisions: `docs/research/accounts-and-orgs.md`.
- **Phase 1 built** (branch `claude/accounts-phase-1-*`):
  - `AUTH_MODE=none|clerk`, our own Hono middleware (`lib/auth.ts`).
  - JIT users, workspaces and memberships, with the first sign-in claiming `usr_local`/`ws_local`.
  - `orgId` on every table, plus owner columns.
  - The tenant layer: `lib/tenant.ts` (AsyncLocalStorage actor), `db/scope.ts` (`inWs`/`mine`), and an Inngest `TenantMiddleware` that carries `event.data.actor`.
  - Per-user settings, providers, secrets (v2 with AAD), memory, files and spend.
  - A per-workspace ledger chain.
  - Per-user live channels.
  - Clerk sign-in, a workspace switcher and sign-out on the web.
  - Phase 1 keeps everything a user makes private to them inside a workspace.
- **Phase 2 built** (branch `claude/accounts-phase-2-*`, migration `0011_sharing`):
  - `agent_access`: share an agent with named members or the whole workspace, for use only. `usable()` in
    `db/scope.ts` widens agent reads; config, memory, tools, sharing, archive and delete stay on `mine()`.
    Each person gets their own DM with a shared agent (`dmChannelFor`).
  - Runs act for the initiator: their model keys, secrets (missing ones go through `request_secret`, never the
    owner's), the lower ceiling, their spend, their memory scope. Approvals answer only to the initiator.
  - `channel_people`: invites, `@person` notifies, mentions-only with two or more people, per-person unread,
    the digest names who said what. Other members' posts don't taint; they're framed as attributed context.
  - Live events about a shared channel fan out to its people's own channels (tokens stay per user).
  - Leaving (Clerk webhook or `POST /api/members/:id/remove`) archives agents, routines and files, deletes
    secrets and model keys, and removes the member from channels and shares.
  - Files posted in a channel are readable by its people (download only; agents still read only the
    initiator's own files).
- **Next (phase 3):** a KMS key-encryption key with per-scope data keys, S3 file ACLs, org secrets, custom
  permissions, an admin console, RLS.
- Decided, still to build: users own agents and can share them; channels hold both people and agents.
  - Decided 2026-11-17: shared agents can be talked to, never configured; no credential lending
    (everyone brings their own keys; the owner keeps the agent and its connectors); model keys are
    per user; in channels with several people agents answer only when @mentioned; a member who
    leaves has their agents, routines and files archived.
- **File uploads** (research: `docs/research/file-uploads.md`) are stored per user in S3.

## Work split (sessions)
1. **This session**: design system (in progress), monorepo scaffold, `packages/shared` API/SSE contract, git init. Then integration, end-to-end testing and merge.
2. **Backend session** (`apps/server`): DB schema, REST, SSE, Inngest worker agent, tools, approvals, routines, ledger, seed.
3. **Frontend session** (`apps/web`): every Part 2 screen against the contract, with a mock API mode so it can run before the backend lands.
4. **Connectors session** (`packages/connectors`): Lua harness, manifest validation, sandbox driver, wasmoon fallback, seeded marketing connectors, tests.

Each works in its own worktree and branch. This session merges them.

## Needed from you to run it for real
- `ANTHROPIC_API_KEY` (or another provider key).
- For real sandboxes: an Inngest Cloud environment on Pro or above with `INNGEST_SIGNING_KEY` and `INNGEST_EVENT_KEY`. Without them, connectors run on the local wasmoon driver.
- Optional: a search API key (e.g. Brave or Exa) for `web_search`, and an X bearer token.
