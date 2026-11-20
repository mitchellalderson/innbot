// Contract between the server and the Lua connector runtime. The connectors session implements it;
// the server session calls it from the `connector_call` tool and the connector test/activate API.
import type { ConnectorManifest } from "@innbot/shared";

/** A request a Lua tool makes through `innbot.http.request`. Never carries secret values. */
export interface BridgeRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /**
   * Name of a declared credential to attach host-side. Left out, a connector with exactly one
   * credential attaches it to requests on that credential's hosts; `false` sends none.
   */
  credential?: string | false;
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
  /**
   * Added: the signed-in user's access token for an OAuth credential that isn't app-only (the host
   * keeps and refreshes it). Null when they haven't signed in.
   */
  getUserToken?: (name: string, account?: string) => Promise<string | null>;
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

/** Added: one poll of a package watch (`watches/<name>.lua`). Runs with read-only effect (GET only). */
export interface WatchRunRequest {
  manifest: ConnectorManifest;
  files: Record<string, string>;
  watch: string;
  /** The cursor the watch returned last time ({} on the first poll). */
  state: Record<string, unknown>;
  /** Routine-level values for the watch's declared params. */
  params: Record<string, string>;
}

export interface WatchEventOut {
  id: string;
  title: string;
  data: unknown;
}

export interface WatchRunResult {
  ok: boolean;
  events: WatchEventOut[];
  /** The new cursor. On failure, the state that was passed in. */
  state: Record<string, unknown>;
  error: string | null;
  logs: string[];
  driver: "inngest-sandbox" | "wasm";
  durationMs: number;
  httpCalls?: number;
  replayed?: boolean;
}

export interface ConnectorDriver {
  kind: "inngest-sandbox" | "wasm";
  run(req: ConnectorRunRequest, bridge: HttpBridge, ctx?: SandboxStepContext): Promise<ConnectorRunResult>;
  /** Added: poll a watch through the same bridge. Both built-in drivers implement it. */
  runWatch?(req: WatchRunRequest, bridge: HttpBridge, ctx?: SandboxStepContext): Promise<WatchRunResult>;
}
