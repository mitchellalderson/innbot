import { serve } from "@hono/node-server";
import type { WorkerConnection } from "inngest/connect";
import { createApp } from "./app";
import { initDb } from "./db/client";
import { env, SERVER_VERSION } from "./env";
import { bus } from "./lib/bus";
import { setSecretsKey } from "./lib/crypto";
import { seed } from "./seed/seed";
import { maybeWelcome } from "./services/onboarding";
import { seededMembers } from "./services/accounts";
import { reencryptLegacySecrets } from "./services/secrets";
import { closeOrphanedToolCalls } from "./services/runs";
import { dropFailedRecordings } from "./services/connectors";
import { LOCAL_ACTOR, withActor, type Actor, asSystem } from "./lib/tenant";
import { db, schema } from "./db/client";
import { and, eq } from "drizzle-orm";
import { startConnectWorker, warnIfDevServerIsOld } from "./inngest/worker";
import { runWorker } from "./workerOnly";

const SHUTDOWN_GRACE_MS = 10_000;

/** Who to seed and welcome at boot: the local owner, or every onboarded member. */
const members = async (): Promise<Actor[]> => (env.authMode === "none" ? [LOCAL_ACTOR] : seededMembers());

const welcome = async () => {
  for (const a of await members()) {
    await withActor(a, () => maybeWelcome()).catch((err) => console.warn("welcome skipped:", (err as Error).message));
  }
};

/** AUTH_MODE=none has no sign-in, so it only listens on loopback. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
const listenHost = () => {
  if (env.authMode === "clerk") return env.host || undefined;
  const host = env.host || "localhost";
  if (!LOOPBACK.has(host)) {
    throw new Error(`AUTH_MODE=none serves one implicit user with no sign-in, so it only listens on loopback (HOST=${host}). Set Clerk keys to serve others.`);
  }
  return host;
};

const main = async () => {
  setSecretsKey(env.secretsKey);
  if (env.role === "worker") return runWorker();
  const hostname = listenHost();
  await initDb({ url: env.databaseUrl, dataDir: env.dataDir });
  const upgraded = await reencryptLegacySecrets();
  const orphans = await asSystem(() => closeOrphanedToolCalls());
  if (orphans) console.log(`Closed ${orphans} steps left running by runs that had ended`);
  const failedRecordings = await asSystem(() => dropFailedRecordings());
  if (failedRecordings) console.log(`Dropped ${failedRecordings} recorded connector failures`);
  if (upgraded) console.log(`Re-encrypted ${upgraded} secrets bound to their workspace and owner`);
  // Seed (first boot) or upgrade seeded text for each member. In none mode that's the local owner.
  for (const a of await members()) await withActor(a, () => seed());
  if (env.authMode === "none") {
    await db()
      .update(schema.memberships)
      .set({ seededAt: new Date() })
      .where(and(eq(schema.memberships.workspaceId, LOCAL_ACTOR.orgId), eq(schema.memberships.userId, LOCAL_ACTOR.userId)));
  }
  // INNBOT_ROLE=web: the functions run in a separate worker (e.g. on Inngest compute).
  const runsFunctions = env.role === "all";
  const useConnect = runsFunctions && env.inngestTransport === "connect";
  const app = createApp({ serveInngest: runsFunctions && !useConnect });
  const server = serve({ fetch: app.fetch, port: env.port, ...(hostname ? { hostname } : {}) }, (info) => {
    const where = !runsFunctions ? "a separate worker" : useConnect ? "Connect worker" : "/api/inngest";
    console.log(`innbot server on http://${hostname ?? "localhost"}:${info.port} (auth: ${env.authMode}, Inngest via ${where}, ${env.inngestDev ? "dev server" : "cloud"})`);
  });
  // Browsers stay connected to Inngest across a server restart, so say we're back: a new version
  // shows the reload prompt. The heartbeat lets them notice when this server stops.
  if (env.authMode === "none") bus.activate(LOCAL_ACTOR);
  bus.broadcast({ type: "hello", serverVersion: SERVER_VERSION, seq: 0 });
  bus.startHeartbeat();

  let worker: WorkerConnection | null = null;
  if (useConnect) {
    // Not awaited before listening: the REST API is useful while Inngest is still coming up, and
    // connect() keeps retrying until the Dev Server or Cloud answers.
    void startConnectWorker()
      .then((w) => {
        worker = w;
        console.log(`Inngest Connect worker connected (${w.connectionId})`);
        void warnIfDevServerIsOld().catch(() => undefined);
        // First run with a model already configured: the Chief of Staff welcomes the user.
        void welcome();
      })
      .catch((err) => console.error("Inngest Connect failed:", err));
  } else {
    // Wait a moment so the Dev Server has synced the app before the event goes out.
    setTimeout(() => {
      void warnIfDevServerIsOld().catch(() => undefined);
      void welcome();
    }, 3000);
  }

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: shutting down`);
    bus.stopHeartbeat();
    const force = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
    force.unref();
    server.close();
    // Lets in-flight steps finish and tells Inngest to send new work elsewhere.
    await worker?.close().catch(() => undefined);
    await bus.flush();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
