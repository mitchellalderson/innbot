// Where the Inngest functions run. By default the server opens an outbound Connect worker
// (INNGEST_TRANSPORT=connect): no public endpoint, and Inngest pushes work over one WebSocket. The
// HTTP `serve()` handler at /api/inngest stays available with INNGEST_TRANSPORT=serve for platforms
// that need it.
import { connect, type WorkerConnection } from "inngest/connect";
import "./agent";
import { agents, inngest } from "./client";
import { functions } from "./functions";

export const allFunctions = () => [...agents.functions(), ...functions];

/**
 * Resolves once the worker is connected. Signals are handled by the caller (index.ts), which also
 * closes the HTTP server, so the SDK's own SIGINT/SIGTERM handling is off.
 */
export const startConnectWorker = (): Promise<WorkerConnection> =>
  connect({ apps: [{ client: inngest, functions: allFunctions() }], handleShutdownSignals: [] });
