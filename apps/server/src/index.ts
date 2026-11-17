import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { initDb } from "./db/client";
import { env } from "./env";
import { setSecretsKey } from "./lib/crypto";
import { seed } from "./seed/seed";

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
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
