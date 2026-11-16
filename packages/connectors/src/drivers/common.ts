import type { BridgeRequest, ConnectorRunRequest, ConnectorRunResult, HttpBridge } from "../types";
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
        credential: typeof raw.credential === "string" ? raw.credential : undefined,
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
