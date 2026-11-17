import { serve } from "@hono/node-server";
import type { WorkerConnection } from "inngest/connect";
import { createApp } from "./app";
import { initDb } from "./db/client";
import { env, SERVER_VERSION } from "./env";
import { bus } from "./lib/bus";
import { setSecretsKey } from "./lib/crypto";
import { seed } from "./seed/seed";
import { maybeWelcome } from "./services/onboarding";
import { startConnectWorker } from "./inngest/worker";

const SHUTDOWN_GRACE_MS = 10_000;

const welcome = () => void maybeWelcome().catch((err) => console.warn("welcome skipped:", (err as Error).message));

const main = async () => {
  setSecretsKey(env.secretsKey);
  await initDb({ url: env.databaseUrl, dataDir: env.dataDir });
  await seed();
  const useConnect = env.inngestTransport === "connect";
  const app = createApp({ serveInngest: !useConnect });
  const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
    const where = useConnect ? "Connect worker" : "/api/inngest";
    console.log(`innbot server on http://localhost:${info.port} (Inngest via ${where}, ${env.inngestDev ? "dev server" : "cloud"})`);
  });
  // Browsers stay connected to Inngest across a server restart, so say we're back: a new version
  // shows the reload prompt. The heartbeat lets them notice when this server stops.
  bus.publish({ type: "hello", serverVersion: SERVER_VERSION, seq: 0 });
  bus.startHeartbeat();

  let worker: WorkerConnection | null = null;
  if (useConnect) {
    // Not awaited before listening: the REST API is useful while Inngest is still coming up, and
    // connect() keeps retrying until the Dev Server or Cloud answers.
    void startConnectWorker()
      .then((w) => {
        worker = w;
        console.log(`Inngest Connect worker connected (${w.connectionId})`);
        // First run with a model already configured: the Chief of Staff welcomes the user.
        welcome();
      })
      .catch((err) => console.error("Inngest Connect failed:", err));
  } else {
    // Wait a moment so the Dev Server has synced the app before the event goes out.
    setTimeout(welcome, 3000);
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
