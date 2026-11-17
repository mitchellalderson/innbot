# innbot

Agent workspace rebuilt on Inngest Agents + Inngest Sandboxes. Read `PLAN.md` first, then the
spec `inngest-rebuild-feature-spec.md` for behaviour.

## Layout
- `packages/shared` — the API, live-event (StreamEvent) and Inngest-event contract (Zod). **Change it only with care**: server and web both build against it. If you must change it, keep changes additive and say so in your report.
- `packages/connectors` — Lua connector runtime (contract in `src/types.ts`).
- `apps/server` — Hono REST (`/api/*`) + an Inngest Connect worker (`INNGEST_TRANSPORT=serve` mounts `/api/inngest` instead). Live updates: `bus.publish` → Inngest Realtime; the browser gets a token from `/api/live/token`. Port 3001.
- `apps/web` — React + Vite + Tailwind. Port 5173, proxies `/api` to 3001.
- `design-system/` — tokens.css, tailwind-preset.ts, DESIGN.md. The web app must use these tokens; no ad-hoc colours.
- `docs/vendor/inngest/` — Inngest Agents and Sandboxes docs (markdown). Use them; the API is experimental and not in model training data.

## Rules
- Use `inngest@4.26.3-agents.19` (`inngest/experimental/agents`, `inngest/experimental`). No hand-written agent loop: use `agents.agent()`, the handler's `loop`, `tool.step` / `tool.group`, `step.waitForEvent`, `step.sandbox`.
- The server owns all state (Postgres via Drizzle; PGlite locally). Threads cannot be read from outside a run, so record what the UI needs as runs progress.
- The host enforces policy (approvals, egress, reach), never the model.
- Secrets are write-only: never returned by the API, never logged, never in tool results.
- pnpm workspaces. TypeScript strict. `pnpm typecheck` and `pnpm test` must pass before you hand back.
- Copy in UI: sentence case, short, calm (spec §6).
- Tests: short, fast, critical path only. No real network, model or Dev Server calls in unit tests; mock time. Each package's suite runs in well under 30s. E2E is one short smoke flow.
