// The live transport over a fake realtime client: open, deliver, reconnect after a drop or silence.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEvent } from "@innbot/shared";
import { serverTransport, type LiveMessage, type RealtimeSubscribe } from "../lib/api";

type FakeSub = ReadableStream<LiveMessage> & { close(): void; push(m: LiveMessage): void; end(): void; closed: boolean };

function fakeRealtime() {
  const subs: FakeSub[] = [];
  const subscribe: RealtimeSubscribe = async () => {
    let ctl!: ReadableStreamDefaultController<LiveMessage>;
    const s = new ReadableStream<LiveMessage>({ start: (c) => void (ctl = c) }) as FakeSub;
    s.closed = false;
    s.push = (m) => ctl.enqueue(m);
    s.end = () => {
      if (!s.closed) ctl.close();
      s.closed = true;
    };
    s.close = s.end;
    subs.push(s);
    return s;
  };
  return { subs, subscribe };
}

const token = { key: "jwt", apiBaseUrl: "http://localhost:8288", channel: "innbot:default", topics: ["posts", "ping"], serverVersion: "0.1.0" };

describe("realtime transport", () => {
  let tokenCalls = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    tokenCalls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe("/api/live/token");
      tokenCalls++;
      return new Response(JSON.stringify(token), { status: 200 });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("delivers events, and re-opens (as a reconnect) after a drop or a silent socket", async () => {
    const rt = fakeRealtime();
    const events: StreamEvent[] = [];
    const opens: boolean[] = [];
    let downs = 0;
    const stop = serverTransport("/api", rt.subscribe).subscribe({
      onEvent: (e) => events.push(e),
      onOpen: (r) => opens.push(r),
      onDown: () => downs++,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(opens).toEqual([false]);
    expect(events[0]).toMatchObject({ type: "hello", serverVersion: "0.1.0" });

    const post = { type: "post.created", post: { id: "p1" } } as unknown as StreamEvent;
    rt.subs[0]!.push({ kind: "data", topic: "ping", data: {} });
    rt.subs[0]!.push({ kind: "data", topic: "posts", data: post });
    await vi.advanceTimersByTimeAsync(0);
    expect(events.slice(1)).toEqual([post]);

    // The socket closes: down, then a fresh token and a reconnect that re-bootstraps.
    rt.subs[0]!.end();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(downs).toBe(1);
    expect(tokenCalls).toBe(2);
    expect(opens).toEqual([false, true]);

    // Open but silent past 45s: the watchdog drops it and reconnects once.
    await vi.advanceTimersByTimeAsync(50_000);
    expect(rt.subs[1]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(downs).toBe(2);
    expect(opens).toEqual([false, true, true]);
    expect(rt.subs).toHaveLength(3);

    stop();
    expect(rt.subs[2]!.closed).toBe(true);
  });

  it("keeps retrying with backoff while the token route is down", async () => {
    vi.stubGlobal("fetch", async () => {
      tokenCalls++;
      return new Response(JSON.stringify({ error: { code: "live_unavailable", message: "x" } }), { status: 503 });
    });
    let downs = 0;
    const stop = serverTransport("/api", fakeRealtime().subscribe).subscribe({ onEvent: () => {}, onOpen: () => {}, onDown: () => downs++ });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);
    expect(tokenCalls).toBe(4);
    expect(downs).toBe(4);
    stop();
  });
});
