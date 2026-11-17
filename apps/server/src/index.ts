import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { initDb } from "./db/client";
import { env } from "./env";
import { setSecretsKey } from "./lib/crypto";
import { seed } from "./seed/seed";
import { maybeWelcome } from "./services/onboarding";

const main = async () => {
  setSecretsKey(env.secretsKey);
  await initDb({ url: env.databaseUrl, dataDir: env.dataDir });
  await seed();
  const app = createApp();
  const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
    console.log(`innbot server on http://localhost:${info.port} (Inngest at /api/inngest, ${env.inngestDev ? "dev server" : "cloud"})`);
  });
  // The SSE stream is one long response. Node's default 5-minute request timeout can cut it, and a
  // proxy in between may then leave the browser on a dead connection, so turn it off.
  const http = server as unknown as { requestTimeout?: number; keepAliveTimeout?: number };
  http.requestTimeout = 0;
  // First run with a model already configured: the Chief of Staff welcomes the user. Wait a moment
  // so the Inngest app is synced before the event goes out.
  setTimeout(() => void maybeWelcome().catch((err) => console.warn("welcome skipped:", (err as Error).message)), 3000);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
