# innbot

A workspace where you and a team of AI agents work together, built on **Inngest Agents** and
**Inngest Sandboxes**. Agents chat with you, hand work to each other, run routines on a schedule or
when something happens, build their own connectors in Lua, and keep durable memory and living docs.
Plug in MCP servers and skills, reach hundreds more apps through the built-in Composio connector,
and share agents with teammates.
It ships set up as a marketing team that watches Hacker News, X and the web and builds your
positioning and audience insight over time.

How it works and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Hosting it:
[docs/DEPLOY.md](docs/DEPLOY.md).

## Run it

You need Node 22, pnpm 11 and a model key (OpenRouter, Anthropic or OpenAI).

```bash
pnpm install
```

```bash
cp .env.example .env
```

Set `OPENROUTER_API_KEY` (or `ANTHROPIC_API_KEY`) in `.env`, then start three processes
(the Inngest Dev Server must be 1.58.0 or later):

```bash
pnpm dev:inngest
```

```bash
pnpm --filter ./apps/server dev
```

```bash
pnpm --filter ./apps/web dev
```

Open http://localhost:5173. The Chief of Staff welcomes you and introduces the team.

## Settings that matter

| Variable | What it does |
|---|---|
| `INNGEST_TRANSPORT` | `connect` (default): the server opens an outbound Connect worker. `serve`: mount `/api/inngest` instead. |
| `CONNECTOR_DRIVER` | Dev Server only: `auto`/`wasm` run connectors in WASM, `inngest-sandbox` uses Cloud sandboxes after `npx inngest-cli@latest login`. On Inngest Cloud connectors always run in sandboxes. |
| `AUTH_MODE` | `none` (default): no sign-in, one owner. `clerk`: sign-in and workspaces; set the `CLERK_*` keys. |
| `DATABASE_URL` | Postgres. Blank uses a local PGlite file in `.data/`. |
| `FILE_STORE` | `local` (default) or `s3` for uploads. |

## Layout

```
apps/server         Hono API, Inngest Connect worker, agents, tools, routines
apps/web            React + Vite app
packages/shared     The contract: API routes, live events and Inngest events (Zod)
packages/connectors Lua connector runtime, sandbox and WASM drivers, 29 built-in connectors
design-system/      Inngest-branded tokens and component rules
docs/               Architecture, research notes, vendored Inngest docs
```

## Checks

```bash
pnpm typecheck
```

```bash
pnpm test
```

Tests are short and critical-path only; the whole suite runs in a few seconds. One end-to-end
check runs the real stack with a mock model (about 20 seconds, no key or network needed):

```bash
pnpm smoke
```
