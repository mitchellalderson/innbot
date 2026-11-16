// Contract between the server and the Lua connector runtime. The connectors session implements it;
// the server session calls it from the `connector_call` tool and the connector test/activate API.
import type { ConnectorManifest } from "@innbot/shared";

/** A request a Lua tool makes through `innbot.http.request`. Never carries secret values. */
export interface BridgeRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** Name of a declared credential to attach host-side. */
  credential?: string;
  /** Connection label for multi-account packages; reads default, writes must name it. */
  account?: string;
}

export interface BridgeResponse {
  status: number;
  headers: Record<string, string>;
  body: string; // secret values redacted
  truncated: boolean;
  /** Added: true when served from a recording with no network. */
  replayed?: boolean;
}

/**
 * Host-side egress. Checks every request and redirect against manifest.hosts, attaches credentials
 * (the tool never sees them), enforces the package-wide rate limit, pauses on 429, redacts secrets
 * from responses and errors, and records/replays test calls.
 */
export type HttpBridge = (req: BridgeRequest) => Promise<BridgeResponse>;

export interface BridgeOptions {
  manifest: ConnectorManifest;
  getSecret: (name: string, account?: string) => Promise<string | null>;
  /** Shared limiter keyed by package name. */
  rateLimiter?: {
    take: (key: string, requests: number, perSeconds: number) => Promise<void>;
    /** Added: pause a package until epoch ms (429 / Retry-After). Calls during a pause fail fast. */
    pause?: (key: string, untilMs: number) => void;
  };
  /** Test recording: first real call saved, same call later replayed with no network. */
  recorder?: { mode: "record" | "replay" | "off"; get: (key: string) => Promise<BridgeResponse | null>; put: (key: string, res: BridgeResponse) => Promise<void> };
  fetchImpl?: typeof fetch;
}

export interface ConnectorRunRequest {
  manifest: ConnectorManifest;
  files: Record<string, string>; // "tools/<name>.lua" -> source
  tool: string;
  input: unknown;
  /** Per-package small storage (JSON-able), returned updated in the result. */
  storage: Record<string, unknown>;
}

export interface ConnectorRunResult {
  ok: boolean;
  output: unknown;
  error: string | null;
  logs: string[];
  storage: Record<string, unknown>;
  driver: "inngest-sandbox" | "wasm";
  durationMs: number;
  /** Added: HTTP calls the tool made through the bridge. */
  httpCalls?: number;
  /** Added: true when every HTTP call (at least one) was served from a recording. */
  replayed?: boolean;
}

/** Minimal slice of an Inngest function context the sandbox driver needs (step + step.sandbox). */
export interface SandboxStepContext {
  // typed loosely on purpose: `step` from an Inngest handler or tool.group with sandboxMiddleware()
  step: any;
}

export interface ConnectorDriver {
  kind: "inngest-sandbox" | "wasm";
  run(req: ConnectorRunRequest, bridge: HttpBridge, ctx?: SandboxStepContext): Promise<ConnectorRunResult>;
}
