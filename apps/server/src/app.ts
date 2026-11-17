import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve as inngestServe } from "inngest/hono";
import { agentsApi } from "./api/agents";
import { channelsApi } from "./api/channels";
import { docsApi } from "./api/docs";
import { filesApi } from "./api/files";
import { HttpError } from "./api/http";
import { bootstrapApi, connectorsApi, memoryApi, miscApi } from "./api/misc";
import { hooksApi, routinesApi } from "./api/routines";
import { liveApi } from "./api/live";
import { workApi } from "./api/work";
import { inngest } from "./inngest/client";
import { allFunctions } from "./inngest/worker";

/** `serveInngest` mounts the HTTP handler at /api/inngest (INNGEST_TRANSPORT=serve). */
export const createApp = ({ serveInngest = false }: { serveInngest?: boolean } = {}) => {
  const app = new Hono();
  app.use("/api/*", cors());
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: { code: err.code, message: err.message } }, err.status);
    console.error("[api]", err);
    return c.json({ error: { code: "internal", message: "Something went wrong on the server." } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "not_found", message: "No such route." } }, 404));

  if (serveInngest) {
    const handler = inngestServe({ client: inngest, functions: allFunctions() });
    app.on(["GET", "POST", "PUT"], "/api/inngest", (c) => handler(c));
  }

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.route("/api", bootstrapApi);
  app.route("/api", agentsApi);
  app.route("/api", channelsApi);
  app.route("/api", workApi);
  app.route("/api", routinesApi);
  app.route("/api", connectorsApi);
  app.route("/api", memoryApi);
  app.route("/api", docsApi);
  app.route("/api", filesApi);
  app.route("/api", miscApi);
  app.route("/api", liveApi());
  app.route("/api/hooks", hooksApi);
  return app;
};
