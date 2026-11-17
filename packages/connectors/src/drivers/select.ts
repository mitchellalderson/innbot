import type { ConnectorDriver } from "../types";
import { wasmDriver } from "./wasm";
import { inngestSandboxDriver } from "./inngest-sandbox";

export type DriverChoice = "auto" | "wasm" | "inngest-sandbox";

export function driverChoice(env: Record<string, string | undefined>): Exclude<DriverChoice, "auto"> {
  const raw = (env.CONNECTOR_DRIVER ?? "auto").trim().toLowerCase();
  if (raw === "wasm") return "wasm";
  if (raw === "inngest-sandbox" || raw === "sandbox") return "inngest-sandbox";
  // auto: sandboxes need Inngest Cloud (Pro), which a signing key implies.
  return env.INNGEST_SIGNING_KEY ? "inngest-sandbox" : "wasm";
}

/**
 * Picks the connector driver from the environment. CONNECTOR_DRIVER = auto (default) | wasm |
 * inngest-sandbox. In auto mode with a signing key, calls made outside an Inngest step (no
 * `ctx.step.sandbox`, e.g. a quick test from the API) fall back to WASM rather than failing.
 */
export function selectDriver(env: Record<string, string | undefined> = process.env): ConnectorDriver {
  const explicit = (env.CONNECTOR_DRIVER ?? "auto").trim().toLowerCase();
  const choice = driverChoice(env);
  if (choice === "wasm") return wasmDriver;
  if (explicit !== "auto") return inngestSandboxDriver;
  return {
    kind: "inngest-sandbox",
    run(req, bridge, ctx) {
      return ctx?.step?.sandbox?.create ? inngestSandboxDriver.run(req, bridge, ctx) : wasmDriver.run(req, bridge);
    },
    runWatch(req, bridge, ctx) {
      return ctx?.step?.sandbox?.create ? inngestSandboxDriver.runWatch!(req, bridge, ctx) : wasmDriver.runWatch!(req, bridge);
    },
  };
}
