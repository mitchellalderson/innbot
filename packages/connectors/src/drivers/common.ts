import type { BridgeRequest, ConnectorRunRequest, ConnectorRunResult, HttpBridge, WatchEventOut, WatchRunRequest, WatchRunResult } from "../types";
import { BridgeError, redact } from "../bridge";
import { normaliseEnvelope, type ResultEnvelope } from "../harness";

/**
 * Wraps the bridge for a Lua transport: takes the request JSON a tool sent, returns response JSON.
 * Failures come back as `{ "error": "..." }` so the tool sees a Lua error it can pcall. Counts calls
 * and replays for the run result.
 */
export function luaTransport(bridge: HttpBridge) {
  const stats = { calls: 0, replayed: 0 };
  const call = async (requestJson: string): Promise<string> => {
    stats.calls++;
    let req: BridgeRequest;
    try {
      const raw = JSON.parse(requestJson);
      req = {
        method: raw.method,
        url: raw.url,
        headers: raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers) ? raw.headers : undefined,
        body: typeof raw.body === "string" ? raw.body : undefined,
        credential: typeof raw.credential === "string" ? raw.credential : raw.credential === false ? false : undefined,
        account: typeof raw.account === "string" ? raw.account : undefined,
      };
    } catch {
      return JSON.stringify({ error: "innbot.http: request was not valid JSON", code: "bad_request" });
    }
    try {
      const res = await bridge(req);
      if (res.replayed) stats.replayed++;
      return JSON.stringify({ status: res.status, headers: res.headers, body: res.body, truncated: res.truncated });
    } catch (e) {
      if (e instanceof BridgeError) return JSON.stringify({ error: e.message, code: e.code });
      // Unknown errors: keep the message generic; the bridge already redacts its own.
      return JSON.stringify({ error: `innbot.http: ${(e as Error)?.message ?? "request failed"}`, code: "network" });
    }
  };
  return { call, stats };
}

export function toRunResult(
  env: ResultEnvelope,
  req: ConnectorRunRequest,
  driver: ConnectorRunResult["driver"],
  startedAt: number,
  stats: { calls: number; replayed: number },
): ConnectorRunResult {
  return {
    ok: env.ok,
    output: env.ok ? env.output : null,
    error: env.ok ? null : env.error,
    logs: env.logs,
    storage: env.ok ? env.storage : req.storage,
    driver,
    durationMs: Date.now() - startedAt,
    httpCalls: stats.calls,
    replayed: stats.calls > 0 && stats.replayed === stats.calls,
  };
}

export function failure(req: ConnectorRunRequest, driver: ConnectorRunResult["driver"], startedAt: number, error: string, logs: string[] = [], stats = { calls: 0, replayed: 0 }): ConnectorRunResult {
  return toRunResult(normaliseEnvelope({ ok: false, error, logs }), req, driver, startedAt, stats);
}

/** Refusals that apply before any driver runs (spec §3.4). */
export function preflight(req: ConnectorRunRequest): string | null {
  const decl = req.manifest.tools.find((t) => t.name === req.tool);
  if (!decl) return `Tool ${req.tool} is not declared by ${req.manifest.name}.`;
  if (decl.movesMoney) return `Tool ${req.tool} moves money or places trades. It is refused.`;
  if (req.files[`tools/${req.tool}.lua`] === undefined) return `Tool ${req.tool} has no tools/${req.tool}.lua.`;
  return null;
}

export { redact };

// ---------- Watches ----------

/** Most events one poll may return; the server dedupes and batches them. */
export const MAX_WATCH_EVENTS = 100;
const MAX_TITLE = 200;
const MAX_EVENT_DATA_BYTES = 8 * 1024;
const MAX_WATCH_STATE_BYTES = 16 * 1024;

/** A watch only reads: the bridge refuses anything but GET before it reaches the network. */
export function readOnlyBridge(bridge: HttpBridge): HttpBridge {
  return async (req) => {
    const method = String(req?.method ?? "GET").toUpperCase();
    if (method !== "GET") throw new BridgeError("bad_request", `Watches only read: ${method} is not allowed, only GET.`);
    return bridge({ ...req, method: "GET" });
  };
}

/** The watch call as a tool-shaped request, so drivers reuse their tool path. */
export function watchAsRun(req: WatchRunRequest): ConnectorRunRequest {
  return { manifest: req.manifest, files: req.files, tool: req.watch, input: { state: req.state ?? {}, params: req.params ?? {} }, storage: {} };
}

/** Refusals before a watch runs. */
export function watchPreflight(req: WatchRunRequest): string | null {
  if (!req.manifest.watches.some((w) => w.name === req.watch)) return `Watch ${req.watch} is not declared by ${req.manifest.name}.`;
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(req.watch)) return `Watch name ${req.watch} is not valid.`;
  if (req.files[`watches/${req.watch}.lua`] === undefined) return `Watch ${req.watch} has no watches/${req.watch}.lua.`;
  return null;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Checks and trims a watch's output: events need a stable id; title and data are capped. */
export function toWatchResult(run: ConnectorRunResult, req: WatchRunRequest): WatchRunResult {
  const base = { logs: run.logs, driver: run.driver, durationMs: run.durationMs, httpCalls: run.httpCalls, replayed: run.replayed };
  const fail = (error: string): WatchRunResult => ({ ...base, ok: false, events: [], state: req.state ?? {}, error });
  if (!run.ok) return fail(run.error ?? "Watch failed");
  const out = run.output as { events?: unknown; state?: unknown } | null;
  if (!isPlainObject(out)) return fail(`watches/${req.watch}.lua must return { events = {...}, state = {...} }`);
  const rawEvents = out.events ?? [];
  if (!Array.isArray(rawEvents) && !(isPlainObject(rawEvents) && Object.keys(rawEvents).length === 0)) return fail("events must be a list");
  const events: WatchEventOut[] = [];
  const seen = new Set<string>();
  for (const e of Array.isArray(rawEvents) ? rawEvents : []) {
    if (!isPlainObject(e)) continue;
    const id = typeof e.id === "string" || typeof e.id === "number" ? String(e.id).slice(0, 200) : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title = (typeof e.title === "string" && e.title.trim() ? e.title.trim() : id).slice(0, MAX_TITLE);
    let data: unknown = e.data ?? null;
    if (JSON.stringify(data).length > MAX_EVENT_DATA_BYTES) data = { truncated: true, text: JSON.stringify(data).slice(0, MAX_EVENT_DATA_BYTES) };
    events.push({ id, title, data });
    if (events.length >= MAX_WATCH_EVENTS) break;
  }
  // An empty Lua table encodes as []; treat it as {}.
  const state = out.state === undefined || (Array.isArray(out.state) && out.state.length === 0) ? {} : out.state;
  if (!isPlainObject(state)) return fail("state must be a table of values");
  if (JSON.stringify(state).length > MAX_WATCH_STATE_BYTES) return fail(`state is limited to ${MAX_WATCH_STATE_BYTES / 1024} KB`);
  return { ...base, ok: true, events, state, error: null };
}

export function watchFailure(req: WatchRunRequest, driver: WatchRunResult["driver"], startedAt: number, error: string): WatchRunResult {
  return { ok: false, events: [], state: req.state ?? {}, error, logs: [], driver, durationMs: Date.now() - startedAt };
}
