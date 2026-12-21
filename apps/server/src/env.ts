// Environment, read once. Secrets in env are never logged.

function authMode(): "none" | "clerk" {
  const asked = process.env.AUTH_MODE;
  if (asked === "none" || asked === "clerk") return asked;
  return process.env.CLERK_SECRET_KEY ? "clerk" : "none";
}
export const env = {
  port: Number(process.env.SERVER_PORT ?? process.env.PORT ?? 3001),
  databaseUrl: process.env.DATABASE_URL || "",
  dataDir: process.env.DATA_DIR || new URL("../../../.data/innbot", import.meta.url).pathname,
  secretsKey: process.env.SECRETS_KEY || "dev-only-change-me-dev-only-change-me",
  anthropicKey: process.env.ANTHROPIC_API_KEY || "",
  openaiKey: process.env.OPENAI_API_KEY || "",
  openrouterKey: process.env.OPENROUTER_API_KEY || "",
  inngestDev: process.env.INNGEST_DEV === "1" || !process.env.INNGEST_SIGNING_KEY,
  inngestDevUrl: process.env.INNGEST_BASE_URL || (process.env.INNGEST_DEV?.startsWith("http") ? process.env.INNGEST_DEV : "http://localhost:8288"),
  signingKey: process.env.INNGEST_SIGNING_KEY || "",
  /**
   * What this process runs. "all" (default): the web app, the API and the Inngest functions.
   * "web": the web app and the API only; the functions run elsewhere. "worker": only the Inngest
   * functions, served at /api/inngest (Inngest compute runs serve apps only), with no migrations,
   * seeding or web app.
   */
  role: (["web", "worker"].includes(process.env.INNBOT_ROLE ?? "") ? process.env.INNBOT_ROLE : "all") as "all" | "web" | "worker",
  /** "connect" (default): the worker dials out to Inngest. "serve": Inngest calls /api/inngest. */
  inngestTransport: (process.env.INNGEST_TRANSPORT === "serve" ? "serve" : "connect") as "connect" | "serve",
  /** Names the Realtime channel, so two servers on one Inngest environment don't share live events. */
  workspaceId: process.env.INNBOT_WORKSPACE_ID || "default",
  /** Realtime base URL handed to the browser, if it differs from the server's (e.g. a remote browser). */
  realtimePublicUrl: process.env.INNGEST_REALTIME_PUBLIC_URL || "",
  connectorDriver: (process.env.CONNECTOR_DRIVER || "auto") as "auto" | "wasm" | "inngest-sandbox",
  /**
   * On Inngest Cloud every connector runs in an Inngest Sandbox, never in-process: CONNECTOR_DRIVER is
   * ignored and nothing falls back to WASM. The Dev Server can't run sandboxes, so WASM is fine there.
   */
  sandboxOnly: process.env.INNGEST_DEV !== "1" && !!process.env.INNGEST_SIGNING_KEY,
  /** Hosted installs: one Composio project for everyone, each person their own Composio user. */
  composioApiKey: process.env.COMPOSIO_API_KEY || "",
  braveKey: process.env.BRAVE_SEARCH_API_KEY || "",
  exaKey: process.env.EXA_API_KEY || "",
  /**
   * The built web app (apps/web/dist). On Inngest Cloud the server serves it when it exists, so one
   * process is the whole app. With the Dev Server it doesn't by default: you're running Vite, and an
   * old build here would quietly show an out-of-date app. WEB_DIST points elsewhere (and turns it on
   * locally); WEB_DIST=off turns it off.
   */
  webDist:
    process.env.WEB_DIST === "off"
      ? ""
      : process.env.WEB_DIST || (process.env.INNGEST_DEV === "1" || !process.env.INNGEST_SIGNING_KEY ? "" : new URL("../../web/dist", import.meta.url).pathname),
  /** Where the dev web app runs, for the pointer page at the server's root. */
  webPort: Number(process.env.WEB_PORT ?? 5173),
  /** The server's public base URL. On Render it defaults to the service's own URL. */
  publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.SERVER_PORT ?? 3001}`,
  /**
   * Accounts. "clerk" when Clerk keys are set (or AUTH_MODE=clerk); "none" otherwise: one implicit
   * local owner, no sign-in, and the server only listens on loopback.
   */
  authMode: authMode(),
  /** Where the server listens. In AUTH_MODE=none it must be a loopback address. */
  host: process.env.HOST || "",
  clerkSecretKey: process.env.CLERK_SECRET_KEY || "",
  clerkPublishableKey: process.env.CLERK_PUBLISHABLE_KEY || process.env.VITE_CLERK_PUBLISHABLE_KEY || "",
  /** PEM public key from the Clerk dashboard (API keys > JWT public key). Makes token checks networkless. */
  clerkJwtKey: (process.env.CLERK_JWT_KEY || "").replace(/\\n/g, "\n"),
  /** Origins allowed to present session tokens (azp), comma-separated. */
  clerkAuthorizedParties: (process.env.CLERK_AUTHORIZED_PARTIES || "").split(",").map((s) => s.trim()).filter(Boolean),
  clerkWebhookSecret: process.env.CLERK_WEBHOOK_SIGNING_SECRET || "",
  /** Clerk org that new users with a verified email at one of `clerkAutoJoinDomains` join (needs the webhook). */
  clerkAutoJoinOrgId: process.env.CLERK_AUTO_JOIN_ORG_ID || "",
  clerkAutoJoinDomains: (process.env.CLERK_AUTO_JOIN_DOMAINS || "").split(",").map((s) => s.trim().toLowerCase().replace(/^@/, "")).filter(Boolean),
  /** With accounts, server env model keys are shared by every user only when this is on (§13: keys are per user). */
  sharedModelKeys: process.env.SHARED_MODEL_KEYS === "1",
  /** Record every model call's prompt and reply as training data (services/training.ts). Off by default. */
  trainingCapture: process.env.TRAINING_CAPTURE === "1",
};

export const SERVER_VERSION = "0.1.0";
