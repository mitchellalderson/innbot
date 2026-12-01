// Typed API client built from the shared route table. The transport is swappable: the real one
// uses fetch against /api plus Inngest Realtime, the mock one runs the same table in the browser.
import type { z } from "zod";
import { routes, type RouteName, type Routes, type StreamEvent } from "@innbot/shared";
import { authHeaders } from "./auth";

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
// REST over fetch; live events over Inngest Realtime. The server hands out a short-lived token
// scoped to its workspace channel (GET /api/live/token) and the browser opens one WebSocket to
// Inngest with it. Every message's `data` is a StreamEvent; the `ping` topic is a 15s heartbeat.

/** What GET /api/live/token returns (apps/server/src/api/live.ts). */
export interface LiveToken {
  key: string;
  apiBaseUrl: string | null;
  channel: string;
  topics: string[];
  serverVersion: string;
}

/** One realtime message, as the Inngest subscription delivers it. */
export interface LiveMessage {
  kind: string;
  topic?: string;
  data: unknown;
}

/** The slice of `inngest/realtime` the transport uses, so tests can pass a fake. */
export type RealtimeSubscribe = (args: {
  key: string;
  channel: string;
  topics: string[];
  apiBaseUrl?: string;
}) => Promise<ReadableStream<LiveMessage> & { close(reason?: string): void }>;

const loadRealtime: RealtimeSubscribe = async (args) => {
  const { subscribe } = await import("inngest/realtime");
  return (await subscribe({ ...args, validate: false })) as unknown as Awaited<ReturnType<RealtimeSubscribe>>;
};

/** Three missed 15s pings. */
const STREAM_SILENCE_MS = 45_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 10_000;

export function serverTransport(base = "/api", realtime: RealtimeSubscribe = loadRealtime): Transport {
  async function request(method: string, path: string, body: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(await authHeaders()), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    // A proxy in front of the server (a deploy, a restart) answers with HTML, not our JSON.
    let json: unknown = null;
    try {
      json = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      if (res.ok) throw new ApiError(res.status, "bad_response", "The server sent something unexpected.");
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
      const down = res.status === 502 || res.status === 503 || res.status === 504;
      throw new ApiError(res.status, err?.code ?? (down ? "unavailable" : "http_error"), err?.message ?? (down ? "The server is restarting." : `Request failed (${res.status})`));
    }
    return json;
  }

  return {
    kind: "server",
    request,
    subscribe({ onEvent, onOpen, onDown }) {
      let opened = false;
      let closed = false;
      // Each connect() bumps this; a stale attempt or reader sees the mismatch and stops.
      let gen = 0;
      let sub: { close(reason?: string): void } | null = null;
      let retry: ReturnType<typeof setTimeout> | null = null;
      let backoff = RETRY_MIN_MS;
      let lastHeard = Date.now();

      // Drops the current attempt and schedules the next. Bumping `gen` makes a second call for the
      // same attempt (the reader ending after the watchdog closed it) a no-op.
      const down = (g: number) => {
        if (closed || g !== gen) return;
        gen++;
        sub?.close("reconnecting");
        sub = null;
        onDown();
        retry = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, RETRY_MAX_MS);
      };

      const connect = async () => {
        retry = null;
        const g = ++gen;
        lastHeard = Date.now();
        let stream: Awaited<ReturnType<RealtimeSubscribe>>;
        let token: LiveToken;
        try {
          token = (await request("GET", "/live/token", undefined)) as LiveToken;
          stream = await realtime({ key: token.key, channel: token.channel, topics: token.topics, apiBaseUrl: token.apiBaseUrl ?? undefined });
        } catch {
          return down(g);
        }
        if (closed || g !== gen) return stream.close("stale");
        sub = stream;
        backoff = RETRY_MIN_MS;
        lastHeard = Date.now();
        // onOpen(true) re-bootstraps and re-checks every busy state: events published while we were
        // away are not replayed, so this is how nothing missed stays missing.
        onOpen(opened);
        opened = true;
        onEvent({ type: "hello", serverVersion: token.serverVersion, seq: 0 });
        const reader = stream.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || g !== gen) break;
            lastHeard = Date.now();
            if (value.kind !== "data" || value.topic === "ping") continue;
            try {
              onEvent(value.data as StreamEvent);
            } catch (e) {
              console.warn("bad stream event", e);
            }
          }
        } catch {
          // Falls through to reconnect.
        }
        down(g);
      };

      void connect();
      // A socket can look open and carry nothing (a proxy or a sleeping laptop can leave it that
      // way). The server pings every 15s; silence for longer means drop it and reconnect.
      const watchdog = setInterval(() => {
        if (closed || !sub || Date.now() - lastHeard < STREAM_SILENCE_MS) return;
        down(gen);
      }, 5_000);

      return () => {
        closed = true;
        gen++;
        if (retry) clearTimeout(retry);
        clearInterval(watchdog);
        sub?.close("unsubscribed");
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
