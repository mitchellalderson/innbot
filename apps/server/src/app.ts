import { trainingApi } from "./api/training";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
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
import { webhooksApi } from "./api/webhooks";
import { membersApi } from "./api/members";
import { libraryApi, mcpCallbackApi } from "./api/library";
import { proactiveApi } from "./api/proactive";
import { env } from "./env";
import { authMiddleware, clerkVerifier, isPublicPath, type ResolveActor, type Verifier } from "./lib/auth";
import { resolveActorFrom } from "./services/accounts";
import { onboard } from "./services/onboarding";
import { clerkProfiles } from "./services/clerkProfiles";
import { inngest } from "./inngest/client";
import { allFunctions } from "./inngest/worker";

export interface AppOptions {
  /** Mounts the HTTP handler at /api/inngest (INNGEST_TRANSPORT=serve). */
  serveInngest?: boolean;
  authMode?: "none" | "clerk";
  /** Folder of the built web app to serve at /. Default: env.webDist when it exists. */
  webDist?: string;
  /** Tests pass a fake verifier and resolver; the server uses Clerk's. */
  verify?: Verifier;
  resolve?: ResolveActor;
}

export const createApp = ({ serveInngest = false, authMode = env.authMode, webDist = env.webDist, verify, resolve }: AppOptions = {}) => {
  const app = new Hono();
  app.use("/api/*", cors());
  app.use(
    "/api/*",
    authMiddleware({
      mode: authMode,
      verify: authMode === "clerk" ? (verify ?? clerkVerifier()) : undefined,
      resolve: authMode === "clerk" ? (resolve ?? resolveActorFrom({ profiles: clerkProfiles(), onboard: () => onboard() })) : undefined,
      isPublic: isPublicPath,
    }),
  );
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
  // What the web needs to start before anyone is signed in.
  app.get("/api/auth/config", (c) => c.json({ authMode, clerkPublishableKey: authMode === "clerk" ? env.clerkPublishableKey : null }));
  app.route("/api", webhooksApi());
  app.route("/api", bootstrapApi);
  app.route("/api", agentsApi);
  app.route("/api", channelsApi);
  app.route("/api", workApi);
  app.route("/api", routinesApi);
  app.route("/api", connectorsApi);
  app.route("/api", memoryApi);
  app.route("/api", docsApi);
  app.route("/api", filesApi);
  app.route("/api", libraryApi);
  app.route("/api", proactiveApi);
  app.route("/api", mcpCallbackApi);
  app.route("/api", miscApi);
  app.route("/api", trainingApi);
  app.route("/api", liveApi());
  app.route("/api", membersApi({ authMode }));
  app.route("/api/hooks", hooksApi);
  if (webDist && existsSync(join(webDist, "index.html"))) mountWeb(app, webDist);
  // Not serving the web build (local development): the root points to the dev web app instead.
  else app.get("/", (c) => c.html(`<!doctype html><meta charset="utf-8"><title>innbot API</title><body style="font:15px system-ui;padding:40px;background:#0b0b0b;color:#ddd">This is innbot's API server. Open the app at <a style="color:#7cc4ff" href="http://localhost:${env.webPort}">http://localhost:${env.webPort}</a>.</body>`));
  return app;
};

/**
 * Serves the built web app, so one process is the whole app in production. Hashed files under
 * /assets/ are cached for good; every other path that isn't a file gets index.html (client routes),
 * never cached, so a deploy reaches browsers on the next load. /api/* is never touched.
 */
const mountWeb = (app: Hono, root: string) => {
  const index = readFileSync(join(root, "index.html"), "utf8");
  const files = serveStatic({ root });
  const isWeb = (method: string, path: string) => (method === "GET" || method === "HEAD") && path !== "/api" && !path.startsWith("/api/");
  app.use("*", async (c, next) => {
    if (!isWeb(c.req.method, c.req.path)) return next();
    const res = await files(c, next); // a file, or on to the index.html fallback below
    if (res instanceof Response) res.headers.set("Cache-Control", c.req.path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
    return res;
  });
  app.get("*", (c) => {
    if (!isWeb(c.req.method, c.req.path)) return c.notFound();
    c.header("Cache-Control", "no-cache");
    return c.html(index);
  });
};
