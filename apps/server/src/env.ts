// Environment, read once. Secrets in env are never logged.
export const env = {
  port: Number(process.env.SERVER_PORT ?? process.env.PORT ?? 3001),
  databaseUrl: process.env.DATABASE_URL || "",
  dataDir: process.env.DATA_DIR || new URL("../../../.data/innbot", import.meta.url).pathname,
  secretsKey: process.env.SECRETS_KEY || "dev-only-change-me-dev-only-change-me",
  anthropicKey: process.env.ANTHROPIC_API_KEY || "",
  openaiKey: process.env.OPENAI_API_KEY || "",
  openrouterKey: process.env.OPENROUTER_API_KEY || "",
  inngestDev: process.env.INNGEST_DEV === "1" || !process.env.INNGEST_SIGNING_KEY,
  signingKey: process.env.INNGEST_SIGNING_KEY || "",
  /** "connect" (default): the worker dials out to Inngest. "serve": Inngest calls /api/inngest. */
  inngestTransport: (process.env.INNGEST_TRANSPORT === "serve" ? "serve" : "connect") as "connect" | "serve",
  /** Names the Realtime channel, so two servers on one Inngest environment don't share live events. */
  workspaceId: process.env.INNBOT_WORKSPACE_ID || "default",
  /** Realtime base URL handed to the browser, if it differs from the server's (e.g. a remote browser). */
  realtimePublicUrl: process.env.INNGEST_REALTIME_PUBLIC_URL || "",
  connectorDriver: (process.env.CONNECTOR_DRIVER || "auto") as "auto" | "wasm" | "inngest-sandbox",
  braveKey: process.env.BRAVE_SEARCH_API_KEY || "",
  exaKey: process.env.EXA_API_KEY || "",
  publicUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.SERVER_PORT ?? 3001}`,
};

export const SERVER_VERSION = "0.1.0";
