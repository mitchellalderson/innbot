// Typed API client built from the shared route table. The transport is swappable: the real one
// uses fetch + EventSource against /api, the mock one runs the same table in the browser.
import type { z } from "zod";
import { routes, type RouteName, type Routes, type StreamEvent } from "@innbot/shared";

type ParamKeys<P extends string> = P extends `${string}:${infer K}/${infer Rest}`
  ? K | ParamKeys<`/${Rest}`>
  : P extends `${string}:${infer K}`
    ? K
    : never;

export type RouteParams<N extends RouteName> = [ParamKeys<Routes[N]["path"]>] extends [never]
  ? undefined
  : Record<ParamKeys<Routes[N]["path"]>, string>;

export type RouteBody<N extends RouteName> = Routes[N] extends { body: infer B extends z.ZodType }
  ? z.input<B>
  : undefined;

export type RouteRes<N extends RouteName> = z.infer<Routes[N]["res"]>;

export type CallOptions<N extends RouteName> = {
  params?: RouteParams<N>;
  body?: RouteBody<N>;
  query?: Record<string, string | number | undefined | null>;
};

export type ConnState = "connecting" | "online" | "offline";

export interface Transport {
  readonly kind: "server" | "mock";
  request(method: string, path: string, body: unknown): Promise<unknown>;
  /** Opens the stream. onOpen fires on first connect and on every reconnect. */
  subscribe(handlers: {
    onEvent: (e: StreamEvent) => void;
    onOpen: (reconnect: boolean) => void;
    onDown: () => void;
  }): () => void;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function buildPath(path: string, params?: Record<string, string>, query?: CallOptions<RouteName>["query"]) {
  let out = path.replace(/:([a-zA-Z]+)/g, (_, k: string) => {
    const v = params?.[k];
    if (v == null) throw new Error(`Missing param ${k} for ${path}`);
    return encodeURIComponent(v);
  });
  if (query) {
    const q = Object.entries(query)
      .filter(([, v]) => v != null && v !== "")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");
    if (q) out += `?${q}`;
  }
  return out;
}

// ---- Real transport -------------------------------------------------------------------------

const STREAM_TYPES: StreamEvent["type"][] = [
  "hello",
  "post.created",
  "post.updated",
  "run.delta",
  "run.reasoning",
  "run.phase",
  "run.updated",
  "toolcall.updated",
  "batch.updated",
  "approval.updated",
  "secret_request.updated",
  "signin.requested",
  "outbox.updated",
  "wait.updated",
  "channel.updated",
  "agent.updated",
  "routine.updated",
  "tasks.changed",
  "doc.updated",
  "notify",
  "spend.updated",
];

/** Three missed 15s pings. */
const STREAM_SILENCE_MS = 45_000;

export function serverTransport(base = "/api"): Transport {
  return {
    kind: "server",
    async request(method, path, body) {
      const res = await fetch(base + path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      const json = text ? (JSON.parse(text) as unknown) : null;
      if (!res.ok) {
        const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
        throw new ApiError(res.status, err?.code ?? "http_error", err?.message ?? `Request failed (${res.status})`);
      }
      return json;
    },
    subscribe({ onEvent, onOpen, onDown }) {
      let es: EventSource | null = null;
      let opened = false;
      let closed = false;
      let retry: ReturnType<typeof setTimeout> | null = null;
      // The server sends a ping every 15s. A connection that stays quiet for longer than this is
      // treated as dead even if EventSource still says it's open (a proxy can leave it that way).
      let lastHeard = Date.now();
      let watchdog: ReturnType<typeof setInterval> | null = null;
      const handle = (ev: MessageEvent) => {
        lastHeard = Date.now();
        try {
          onEvent(JSON.parse(ev.data as string) as StreamEvent);
        } catch (e) {
          console.warn("bad stream event", e);
        }
      };
      const connect = () => {
        es = new EventSource(base + "/stream");
        lastHeard = Date.now();
        es.onopen = () => {
          lastHeard = Date.now();
          onOpen(opened);
          opened = true;
        };
        es.addEventListener("ping", () => {
          lastHeard = Date.now();
        });
        es.onmessage = handle;
        for (const t of STREAM_TYPES) es.addEventListener(t, handle as EventListener);
        es.onerror = () => {
          onDown();
          // EventSource retries on its own unless the server closed with an error status.
          if (es?.readyState === EventSource.CLOSED && !closed) {
            retry = setTimeout(connect, 2000);
          }
        };
      };
      connect();
      watchdog = setInterval(() => {
        if (closed || Date.now() - lastHeard < STREAM_SILENCE_MS) return;
        // Quiet for too long: drop it and reconnect. onOpen(reconnect) re-bootstraps and re-checks
        // every busy state, so nothing missed is lost.
        es?.close();
        onDown();
        connect();
      }, 5_000);
      return () => {
        closed = true;
        if (retry) clearTimeout(retry);
        if (watchdog) clearInterval(watchdog);
        es?.close();
      };
    },
  };
}

// ---- Client ---------------------------------------------------------------------------------

let transport: Transport = serverTransport();

export function setTransport(t: Transport) {
  transport = t;
}
export function getTransport() {
  return transport;
}

export async function call<N extends RouteName>(name: N, opts: CallOptions<N> = {}): Promise<RouteRes<N>> {
  const r = routes[name];
  const path = buildPath(r.path, opts.params as Record<string, string> | undefined, opts.query);
  return (await transport.request(r.method, path, opts.body)) as RouteRes<N>;
}

/** Shorthand helpers: api.getAgent({ params: { id } }) */
export const api = new Proxy({} as { [N in RouteName]: (opts?: CallOptions<N>) => Promise<RouteRes<N>> }, {
  get: (_t, name: string) => (opts?: CallOptions<RouteName>) => call(name as RouteName, opts),
});

// ---- Contract-gap routes (see src/contract-gaps.ts) ------------------------------------------
import { gapRoutes } from "../contract-gaps";
type GapRoutes = typeof gapRoutes;
type GapName = keyof GapRoutes;

/** Calls a route the shared contract does not define yet. Rejects with ApiError(404) on a server without it. */
export async function callGap<N extends GapName>(
  name: N,
  opts: { params?: Record<string, string>; query?: CallOptions<RouteName>["query"]; body?: unknown } = {},
): Promise<z.infer<GapRoutes[N]["res"]>> {
  const r = gapRoutes[name];
  const path = buildPath(r.path, opts.params, opts.query);
  return (await transport.request(r.method, path, opts.body)) as z.infer<GapRoutes[N]["res"]>;
}
