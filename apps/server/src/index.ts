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
  serve({ fetch: app.fetch, port: env.port }, (info) => {
    console.log(`innbot server on http://localhost:${info.port} (Inngest at /api/inngest, ${env.inngestDev ? "dev server" : "cloud"})`);
  });
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
