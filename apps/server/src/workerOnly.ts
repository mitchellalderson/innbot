// INNBOT_ROLE=worker: only the Inngest functions, served at /api/inngest. For Inngest compute, which
// runs serve apps in a container it starts and stops (scale to zero), beside a web process that owns
// migrations, seeding, the API and the web app. Everything shared lives in Postgres.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { serve as inngestServe } from "inngest/hono";
import { initDb } from "./db/client";
import { env, SERVER_VERSION } from "./env";
import { bus } from "./lib/bus";
import { inngest } from "./inngest/client";
import { allFunctions } from "./inngest/worker";

const SHUTDOWN_GRACE_MS = 10_000;

export const runWorker = async () => {
  // PGlite is a local file: a worker has to share the web process's Postgres.
  if (!env.databaseUrl) throw new Error("INNBOT_ROLE=worker needs DATABASE_URL (the web process's Postgres).");
  if (!env.inngestDev && !env.signingKey) throw new Error("INNBOT_ROLE=worker needs INNGEST_SIGNING_KEY to check Inngest's requests.");
  await initDb({ url: env.databaseUrl, migrate: false });

  const app = new Hono();
  app.get("/api/health", (c) => c.json({ ok: true, role: "worker", version: SERVER_VERSION }));
  const handler = inngestServe({ client: inngest, functions: allFunctions() });
  app.on(["GET", "POST", "PUT"], "/api/inngest", (c) => handler(c));

  // Every request is signed by Inngest, so the worker listens on all interfaces.
  const hostname = env.host || "0.0.0.0";
  const server = serve({ fetch: app.fetch, port: env.port, hostname }, (info) => {
    console.log(`innbot worker on http://${hostname}:${info.port}/api/inngest (${env.inngestDev ? "dev server" : "cloud"})`);
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: shutting down`);
    const force = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
    force.unref();
    server.close();
    await bus.flush();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
};
