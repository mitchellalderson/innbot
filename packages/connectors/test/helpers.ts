import type { ConnectorManifest } from "@innbot/shared";

export function manifest(over: Partial<ConnectorManifest> = {}): ConnectorManifest {
  return {
    name: "demo",
    title: "Demo",
    description: "A demo connector",
    hosts: ["api.example.org"],
    credentials: [],
    rateLimit: { requests: 100, perSeconds: 1 },
    limits: { timeoutMs: 5000, memoryMb: 32, maxResponseBytes: 100_000 },
    tools: [{ name: "fetch_thing", description: "", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: {} }],
    watches: [],
    ...over,
  };
}

export interface FakeCall { url: string; method: string; headers: Record<string, string>; body?: string }

/** A fetch that answers from a route table and records what it was sent. */
export function fakeFetch(routes: Record<string, (call: FakeCall) => Response>) {
  const calls: FakeCall[] = [];
  const impl = (async (input: any, init: any = {}) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const call = { url, method: init.method ?? "GET", headers, body: init.body };
    calls.push(call);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => `${u.origin}${u.pathname}` === k || url.startsWith(k));
    if (!key) return new Response("not found", { status: 404 });
    return routes[key]!(call);
  }) as typeof fetch;
  return { impl, calls };
}

export const ok = (body: string | object, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
