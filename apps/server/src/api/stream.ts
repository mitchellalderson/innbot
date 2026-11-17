// GET /api/stream: one SSE stream per client (events.ts). `id:` is the bus seq; Last-Event-ID resumes.
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { SERVER_VERSION } from "../env";
import { bus, type BusEntry } from "../lib/bus";

const HEARTBEAT_MS = 15_000;

export const streamApi = new Hono().get("/stream", (c) =>
  streamSSE(c, async (stream) => {
    const queue: BusEntry[] = [];
    let wake: (() => void) | null = null;
    const unsubscribe = bus.subscribe((e) => {
      queue.push(e);
      wake?.();
    });
    stream.onAbort(() => {
      unsubscribe();
      wake?.();
    });

    await stream.writeSSE({ event: "hello", id: String(bus.lastSeq), data: JSON.stringify({ type: "hello", serverVersion: SERVER_VERSION, seq: bus.lastSeq }) });
    // Resume: replay what the client missed. If the gap is gone, the hello tells it to re-bootstrap.
    const last = Number(c.req.header("last-event-id") ?? c.req.query("lastEventId") ?? NaN);
    if (Number.isFinite(last)) {
      for (const e of bus.since(last) ?? []) queue.unshift(e);
      queue.sort((a, b) => a.seq - b.seq);
    }

    let lastBeat = Date.now();
    while (!stream.aborted) {
      while (queue.length) {
        const e = queue.shift()!;
        await stream.writeSSE({ event: e.event.type, id: String(e.seq), data: JSON.stringify(e.event) });
      }
      if (Date.now() - lastBeat >= HEARTBEAT_MS) {
        // A named event, not a comment: EventSource never surfaces comments, and the client uses
        // pings to notice a connection that looks open but has gone quiet.
        await stream.writeSSE({ event: "ping", data: "{}" });
        lastBeat = Date.now();
      }
      // An event that arrived during the writes above is sent now, not after the next wait.
      if (queue.length) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, HEARTBEAT_MS);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      wake = null;
    }
    unsubscribe();
  }),
);
