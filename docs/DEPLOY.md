# Hosting innbot

What you need to set up to run innbot for real users, and every setting it reads. For running it
on your laptop, see the [README](../README.md).

## The shape of a hosted install

```
 Browser ──▶ server (Node, one instance: web app + /api) ──▶ Postgres
    │                    │  ▲
    │ WebSocket          │  │ outbound Connect
    │ (Realtime)         │  └──▶ S3 (files)
    └──▶ Inngest Cloud ◀─┘
           │ Sandboxes
           ▼
     Lua connectors ──shim──▶ server's HTTP bridge
```

- **The server is a long-running Node process**, not a serverless function. It holds an outbound
  Connect worker open to Inngest, so it needs a host that runs containers or processes: Fly.io,
  Render, Railway, ECS or a VM.
- **Run one server instance** for now. A few things are kept in memory per process: live event
  fan-out, webhook rate limits, hop counters. Two instances would each enforce their own limits.
- **One process serves everything.** The web app is static files (`vite build`), and the server
  serves them from `apps/web/dist` alongside `/api/*`. Hosting the web app elsewhere also works
  (see [Web app](#7-web-app)).
- **Nothing calls into the server from Inngest.** With Connect the worker dials out, so the server
  only needs to be reachable by browsers and by incoming webhooks.

## On Render

`render.yaml` at the repo root is a Render Blueprint for this setup: one web service (Node 22, one
instance, `starter` plan, health check `/api/health`) with a 5 GB persistent disk for uploaded
files, and a Render Postgres 16, both in Virginia, close to Inngest Cloud.

Render has no S3-style storage, so files go on the disk (`FILE_STORE=local`,
`FILE_DIR=/var/data/files`) instead of a bucket. That fits one instance. What it costs: deploys
have a short gap (a service with a disk can't deploy without downtime; runs carry on in Inngest),
the service can't scale out, and backups are Render's daily disk snapshots. To move to S3 or R2
later, set `FILE_STORE=s3` and the `S3_*` settings; files already on the disk don't move by
themselves.

1. Set up Inngest Cloud and Clerk first (below). Skip [File storage](#3-file-storage).
2. In Render: **New → Blueprint**, pick this repository. Render reads `render.yaml` and asks for
   every value marked `sync: false`: the Inngest keys, the Clerk keys (the publishable key twice,
   once as `VITE_CLERK_PUBLISHABLE_KEY` for the web build), `CLERK_AUTHORIZED_PARTIES` and the
   optional model, Composio and search keys.
3. `DATABASE_URL` comes from the Blueprint's database and `SECRETS_KEY` is generated. **Copy
   `SECRETS_KEY` somewhere safe** after the first deploy (see [Secrets key](#5-secrets-key)).
4. `PUBLIC_URL` defaults to the service's `onrender.com` URL. Set it when you add a custom domain,
   and add that domain to Clerk and to `CLERK_AUTHORIZED_PARTIES`.
5. Then run the checks in [Before you open it to people](#before-you-open-it-to-people).

The `starter` plan has 512 MB of memory; move to `standard` if the server restarts under load.
`SHARED_MODEL_KEYS` is on in the Blueprint, so everyone runs on the server's OpenRouter key; set
it to `0` to make each person bring their own.

## Worker on Inngest compute (prepared, not live)

Inngest compute can run the Inngest functions instead of the Render service: Render keeps the web
app and the API (`INNBOT_ROLE=web`), and compute runs only the functions in a container Inngest
starts and stops (`INNBOT_ROLE=worker`, served at `/api/inngest`, since compute runs serve apps
only). The files for it are in the repo: `inngest.toml`, `Dockerfile.worker` and `.dockerignore`.
Compute is in internal testing; the internal guide is "Getting started with Inngest compute".

**Blocked on, before switching:**

- **Secrets.** `inngest.toml` has no way to set environment variables yet, and secrets must never be
  baked into the image (`.dockerignore` keeps `.env` out). The worker needs `DATABASE_URL`,
  `SECRETS_KEY` (the same value as Render's), `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY`,
  `INNBOT_WORKSPACE_ID`, the model keys (`OPENROUTER_API_KEY`, `SHARED_MODEL_KEYS`),
  `COMPOSIO_API_KEY`, `BRAVE_SEARCH_API_KEY`, `FILE_STORE` and the `S3_*` settings.
- **The account and environment.** Compute runs only in a compute-enabled account's Production
  environment (rs-ashburn shard, image builds on). innbot uses the "Innbot" environment today.
- **Files.** The worker can't see Render's disk, so uploaded files have to move to S3 or R2
  (`FILE_STORE=s3`, on both sides) first.
- **The database.** The worker connects from outside Render, so Render Postgres needs external
  access (an `ipAllowList` entry in `render.yaml`, or `0.0.0.0/0` with its password and TLS).
  Each cold start opens a new pool (up to 10 connections).

**Switching, once those are settled:**

1. Install Docker, then `npx inngest-cli@latest login` (Production environment) and
   `npx inngest-cli@latest deploy` from the repo root. It builds `Dockerfile.worker` for
   linux/amd64, and Inngest syncs the `innbot` app. Don't use Resync on a hosted app: deploy again.
2. On Render, set `INNBOT_ROLE=web` and redeploy, so the Render service stops running functions.
   Until then both would serve the same app.
3. Redeploy the worker after every change to `apps/server` or `packages/*`. Migrations run only on
   the web process, so deploy Render first when a change adds one.

Compute has no logs yet, so `console` output from the worker isn't visible anywhere; a run's
trace in the dashboard is the only record.

## Accounts to set up

| Service | What for | What you need from it |
|---|---|---|
| **Inngest Cloud** | Runs every agent run, routine and step; Realtime for live updates; Sandboxes for connectors | An app environment (Production, or a branch environment for staging). Its **event key** and **signing key**. **Sandboxes are required**: on Cloud every connector runs in one, so you need a plan that includes them and enough sandbox concurrency (we hit the limit earlier in the demo org). |
| **Postgres** | All state | A database URL. Postgres 15+. Neon, Supabase, RDS or Fly Postgres all work. |
| **S3-compatible storage** | Uploaded files | A private bucket and an access key limited to it. AWS S3, Cloudflare R2 or MinIO. |
| **Clerk** | Sign-in and organisations (workspaces) | An application, with **Organizations turned on** for shared workspaces. Publishable key, secret key, and optionally the JWT public key and a webhook. |
| **A model provider** | The agents | Per user by default: each person adds their own key in Settings. Optionally a shared OpenRouter key (see `SHARED_MODEL_KEYS`). |
| **Brave or Exa** (optional) | Web search tool | An API key. Without one, agents have no search but can still read pages. |

## Step by step

### 1. Inngest Cloud

1. In the Inngest dashboard, pick the environment (Production or a branch environment).
2. Copy the **signing key** and an **event key** (Manage → Event keys).
3. Set `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY`, and leave `INNGEST_DEV` unset.
4. Keep `INNGEST_TRANSPORT=connect`. The app appears in the dashboard as `innbot` once the server
   starts and its worker connects; there is no URL to register.
5. For a branch environment, also set `INNGEST_ENV` to the branch name.

### 2. Postgres

1. Create a database and set `DATABASE_URL` (`postgres://user:pass@host:5432/innbot`, with
   `?sslmode=require` if your provider wants it).
2. Nothing else: **migrations run on server start.**
3. Moving from your local install? The local PGlite data in `.data/innbot` doesn't move across
   automatically. A hosted install starts empty, and the first person to sign in gets the seeded
   marketing team.

### 3. File storage

1. Create a **private** bucket. Uploads and downloads go through the server, so the bucket needs no
   public access and no CORS rules.
2. Create an access key that can read, write and delete in that bucket only.
3. Set `FILE_STORE=s3`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_REGION`
   (`auto` for R2), and `S3_ENDPOINT`, which is required for every provider (AWS:
   `https://s3.<region>.amazonaws.com`; R2:
   `https://<account>.r2.cloudflarestorage.com`). `S3_PREFIX` puts everything under a folder if the
   bucket is shared.

### 4. Clerk

1. Create a Clerk application and turn on **Organizations**. Each organisation is a shared workspace;
   everyone also gets a personal one.
2. Set `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` on the server, and the same publishable key as
   `VITE_CLERK_PUBLISHABLE_KEY` when **building** the web app (Vite bakes it in at build time).
3. Set `CLERK_AUTHORIZED_PARTIES` to your web origin, e.g. `https://app.example.com`.
4. Recommended: paste the **JWT public key** (Clerk → API keys) into `CLERK_JWT_KEY`, so token checks
   need no network call. One line with `\n` for newlines is fine.
5. Recommended: add a webhook in Clerk pointing to `https://<server>/api/webhooks/clerk`, subscribed
   to `user.created`, `user.updated`, `organization.created`, `organization.updated` and
   `organizationMembership.deleted`. Set its signing secret as
   `CLERK_WEBHOOK_SIGNING_SECRET`. It keeps names current and archives the things of people who leave
   an organisation. Without it, sign-in still works, but leaving is only handled from innbot's own
   members screen.
   To put everyone from your company in one organisation, set `CLERK_AUTO_JOIN_ORG_ID` (the org's
   `org_…` id) and `CLERK_AUTO_JOIN_DOMAINS` (e.g. `inngest.com`). On `user.created`, anyone with a
   verified email at one of those domains becomes a member, with no invitation to accept. Pair it with
   Clerk's sign-up allowlist if only those domains should sign up at all.
6. Add your production domain to Clerk's allowed origins and redirect URLs.

With `CLERK_SECRET_KEY` set, `AUTH_MODE` becomes `clerk` by itself. **Never deploy with
`AUTH_MODE=none`**: it has no sign-in at all, which is why the server then refuses to listen on
anything but loopback.

### 5. Secrets key

Generate one and keep it somewhere safe:

```bash
openssl rand -base64 48
```

Set it as `SECRETS_KEY`. It encrypts every stored secret (connector keys, model keys, MCP tokens).
**If you lose it or change it, every stored secret becomes unreadable** and people have to enter
their keys again. Never use the default `dev-only-change-me…` value outside your laptop. The server
doesn't refuse the default yet, so setting it is on you.

### 6. The server

- **Runtime:** Node 22, pnpm 11. Install from the repo root with `pnpm install --frozen-lockfile`,
  build the web app (see [Web app](#7-web-app)), then start with `pnpm --filter ./apps/server start`
  (runs TypeScript directly with `tsx`; there is no separate build step for the server).
- **Port:** `PORT` or `SERVER_PORT` (default 3001). With Clerk on, the server listens on all
  interfaces; leave `HOST` unset unless you need to pin it.
- **`PUBLIC_URL`:** the server's public base URL, e.g. `https://app.example.com`. It builds the URLs
  shown for webhook routines and the MCP OAuth redirect (`<PUBLIC_URL>/api/mcp/callback`). If it's
  wrong, webhook routines show a bad URL and MCP sign-in fails.
- **Health check:** `GET /api/health` returns `{"ok":true}`.
- **Disk:** none needed with Postgres and S3. (`DATA_DIR` only matters for PGlite.)
- **Restarts are safe:** runs are durable in Inngest, so a deploy mid-run resumes where it stopped.

### 7. Web app

Build it with the Clerk key baked in:

```bash
VITE_CLERK_PUBLISHABLE_KEY=pk_live_… pnpm --filter ./apps/web build
```

That writes static files to `apps/web/dist`, and **the server serves them** when that folder
exists and it's connected to Inngest Cloud: one process, one origin, nothing else to host. (With the
local Dev Server it doesn't, so an old build can't hide your Vite changes; set `WEB_DIST` to try
single-process mode locally.) Run the build in your container image (or
build step) before starting the server, so `apps/web/dist` is on the server's disk. A Dockerfile
boils down to:

```bash
pnpm install --frozen-lockfile
VITE_CLERK_PUBLISHABLE_KEY=pk_live_… pnpm --filter ./apps/web build
pnpm --filter ./apps/server start
```

Client routes get `index.html`. `index.html` is never cached, so a deploy reaches browsers on the
next load; the hashed files under `/assets/` are cached for good.

**Hosting the web app separately instead** (set `WEB_DIST=off` on the server): put `dist/`
anywhere, as long as `/api/*` on the same origin reaches the server.

- **Vercel, Netlify or Cloudflare Pages:** add a rewrite from `/api/:path*` to
  `https://<server>/api/:path*`, and a fallback to `/index.html` for client routes.
- **A proxy** (Caddy, nginx): serve `dist/` at `/` with a fallback to `index.html`, and proxy
  `/api/*` to the server.

Live updates don't go through your proxy: the browser gets a short-lived token from
`/api/live/token` and opens a WebSocket straight to Inngest Realtime.

## Every setting

**Required for a hosted install**

| Variable | Value |
|---|---|
| `INNGEST_SIGNING_KEY` | From the Inngest environment |
| `INNGEST_EVENT_KEY` | From the Inngest environment |
| `DATABASE_URL` | Postgres URL |
| `SECRETS_KEY` | 32+ random characters; back it up |
| `CLERK_PUBLISHABLE_KEY` | `pk_live_…` |
| `CLERK_SECRET_KEY` | `sk_live_…` |
| `VITE_CLERK_PUBLISHABLE_KEY` | Same as `CLERK_PUBLISHABLE_KEY`, at web build time |
| `PUBLIC_URL` | `https://app.example.com` (on Render, defaults to the service's URL) |
| `FILE_STORE` | `s3`, or `local` with `FILE_DIR` on a persistent disk (one instance) |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_ENDPOINT` | Your bucket, with `FILE_STORE=s3` |

**Recommended**

| Variable | Value |
|---|---|
| `CLERK_AUTHORIZED_PARTIES` | Your web origin(s), comma-separated |
| `CLERK_JWT_KEY` | Clerk's JWT public key (PEM) |
| `CLERK_WEBHOOK_SIGNING_SECRET` | From the Clerk webhook |
| `CLERK_AUTO_JOIN_ORG_ID`, `CLERK_AUTO_JOIN_DOMAINS` | Org id and comma-separated email domains whose new users join that org (needs the webhook) |
| `INNBOT_WORKSPACE_ID` | A name unique to this install, e.g. `prod`. Names the Realtime channel, so two installs sharing one Inngest environment don't see each other's live events. |

**Optional**

| Variable | Default | What it does |
|---|---|---|
| `S3_ENDPOINT` | none (required with `FILE_STORE=s3`) | The store's endpoint, e.g. `https://s3.us-east-1.amazonaws.com` or your R2 or MinIO URL |
| `S3_PREFIX` | none | Folder inside the bucket |
| `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | none | Server-wide model keys. With accounts they're used **only** if `SHARED_MODEL_KEYS=1`; otherwise each person adds their own. |
| `SHARED_MODEL_KEYS` | off | `1` lets every user run on the server's model keys (you pay for everyone). |
| `CONNECTOR_DRIVER` | `auto` | Ignored on Inngest Cloud: there every connector runs in an Inngest Sandbox, with no in-process fallback. Only matters on the Dev Server. |
| `INNGEST_ENV` | none | Inngest branch environment name |
| `INNBOT_ROLE` | `all` | `web`: the web app and the API only, with the functions in a separate worker. `worker`: only the functions at `/api/inngest` (needs Postgres; no migrations, seeding or web app). See [Worker on Inngest compute](#worker-on-inngest-compute-prepared-not-live). |
| `INNGEST_TRANSPORT` | `connect` | `serve` mounts `/api/inngest` for Inngest to call instead; you then register that URL in the dashboard. |
| `WEB_DIST` | `apps/web/dist` on Cloud, unset with the Dev Server | Where the built web app is. Setting it also serves it locally; `off` stops the server serving it. |
| `INNGEST_REALTIME_PUBLIC_URL` | Inngest's | Only if browsers must reach Realtime through a different URL |
| `COMPOSIO_API_KEY` | none | **Recommended for hosted installs.** A Composio project key (full access, from platform.composio.dev → Settings → Project Settings → API Keys). Everyone shares the project, each as their own Composio user, so customers connect apps with one sign-in card and never need a Composio account. You pay Composio for all users. Unset: each person adds their own key. |
| `BRAVE_SEARCH_API_KEY`, `EXA_API_KEY` | none | Web search for agents |
| `PORT` / `SERVER_PORT` | 3001 | Server port |
| `AUTH_MODE` | `clerk` when Clerk keys are set | Leave unset |
| `HOST` | all interfaces | Pin the listen address |

**Local only (don't set in production):** `INNGEST_DEV`, `DATA_DIR`, `WEB_PORT`. (`FILE_DIR` only with a persistent disk, as on Render.)

## Before you open it to people

1. `/api/health` is OK, and the Inngest dashboard shows the `innbot` app connected.
2. Sign in, create an organisation, and check the Chief of Staff's welcome arrives.
3. Add a model key in Settings and send a message: the reply streams in.
4. Upload a file and download it again (checks S3).
5. Run a built-in connector tool, e.g. ask Scout for today's Hacker News stories. In the Inngest
   dashboard the run should show sandbox steps. On Cloud connectors only run in sandboxes, so if
   this fails on limits, raise the environment's sandbox concurrency; there is no fallback.
6. Press Stop on a running reply: the run shows as cancelled in Inngest.
7. Invite a second person to the organisation and share an agent with them.
8. If you use MCP servers with OAuth: add one and sign in (checks `PUBLIC_URL`).

## Not covered yet

- **Several server instances.** It runs as one instance for now; scaling out needs the in-memory
  limits moved to Postgres.
- **Key rotation.** `SECRETS_KEY` can't be rotated without re-entering secrets. A proper KMS
  key-encryption key is planned for accounts phase 3.
- **Backups.** Use your Postgres provider's point-in-time recovery and bucket versioning.
