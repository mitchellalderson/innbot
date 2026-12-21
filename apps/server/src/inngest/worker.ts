// Where the Inngest functions run. By default the server opens an outbound Connect worker
// (INNGEST_TRANSPORT=connect): no public endpoint, and Inngest pushes work over one WebSocket. The
// HTTP `serve()` handler at /api/inngest stays available with INNGEST_TRANSPORT=serve for platforms
// that need it.
import { connect, type WorkerConnection } from "inngest/connect";
import { env } from "../env";
import "./agent";
import { agents, inngest } from "./client";
import { functions } from "./functions";

/**
 * The oldest Dev Server for agent threads. Before 1.56 agents never answer; before 1.58 a thread past
 * 512 KB can't save that it read a message, so it answers the same one again.
 */
const MIN_DEV_SERVER = "1.58.0";

const olderThan = (version: string, min: string) => version.localeCompare(min, undefined, { numeric: true }) < 0;

/** An older Dev Server fails quietly (see MIN_DEV_SERVER). Say so at startup. */
export const warnIfDevServerIsOld = async () => {
  if (!env.inngestDev) return;
  const { version } = (await fetch(new URL("/dev", env.inngestDevUrl)).then((r) => r.json())) as { version: string };
  const number = version.split("-")[0]!;
  if (olderThan(number, MIN_DEV_SERVER)) {
    console.error(`Inngest Dev Server ${number} is too old: agents may not answer, and long conversations repeat themselves. Use ${MIN_DEV_SERVER} or later: npx inngest-cli@latest dev --no-discovery`);
  }
};

export const allFunctions = () => [...agents.functions(), ...functions];

/**
 * Resolves once the worker is connected. Signals are handled by the caller (index.ts), which also
 * closes the HTTP server, so the SDK's own SIGINT/SIGTERM handling is off.
 */
export const startConnectWorker = (): Promise<WorkerConnection> =>
  connect({ apps: [{ client: inngest, functions: allFunctions() }], handleShutdownSignals: [] });
