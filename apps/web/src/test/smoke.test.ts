// One smoke flow in mock mode plus the reconnect re-check. Fake timers keep it to milliseconds.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.stubGlobal("location", { search: "", hash: "" });

const { MockServer, mockTransport } = await import("../mock/server");
const { setTransport, api } = await import("../lib/api");
const store = await import("../store/app");

describe("mock mode", () => {
  let mock: InstanceType<typeof MockServer>;

  beforeAll(async () => {
    vi.useFakeTimers();
    mock = new MockServer();
    setTransport(mockTransport(mock));
    mockTransport(mock).subscribe({ onEvent: store.applyEvent, onOpen: () => undefined, onDown: () => undefined });
    const boot = store.loadBootstrap();
    await vi.advanceTimersByTimeAsync(500);
    await boot;
  });
  afterAll(() => vi.useRealTimers());

  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const home = () => store.useApp.getState().timelines["ch_home"]!;

  it("runs a message through work, fan-out, approval and a stored reply", async () => {
    const loaded = store.loadTimeline("ch_home");
    await tick(500);
    await loaded;
    const before = home().posts.length;

    const sent = store.sendMessage("ch_home", "How did the launch go?");
    await tick(500);
    await sent;
    expect(store.useApp.getState().pending).toHaveLength(0);

    // Work runs until it asks for approval.
    await tick(20_000);
    const ask = home().approvals.find((a) => a.status === "pending" && a.tool === "notion_update_page");
    expect(ask).toBeTruthy();
    expect(home().workCards.some((w) => w.calls.length > 0 && w.runId === ask!.runId)).toBe(true);
    expect(home().batches.some((b) => b.parentRunId === ask!.runId)).toBe(true);

    const answered = api.answerApproval({ params: { id: ask!.id }, body: { decision: "approve", scope: "once" } });
    await tick(500);
    await answered;
    await tick(20_000);

    const s = store.useApp.getState();
    const reply = home().posts.find((p) => p.runId === ask!.runId && p.kind === "agent" && p.text.startsWith("Here's the launch"));
    expect(reply).toBeTruthy();
    expect(home().posts.length).toBeGreaterThan(before);
    expect(s.streams[ask!.runId]).toBeUndefined(); // stream replaced by the stored post
    expect(s.phases[ask!.runId]).toBeUndefined(); // no spinner left behind
  });

  it("drops stale busy state when a timeline is re-checked after reconnect", async () => {
    store.useApp.setState((st) => ({
      phases: { ...st.phases, ghost: { runId: "ghost", channelId: "ch_home", agentId: "ag_home", phase: "thinking", detail: null, startedAt: new Date().toISOString() } },
      streams: { ...st.streams, ghost: { runId: "ghost", channelId: "ch_home", text: "half", reasoning: "", startedAt: Date.now() } },
    }));
    const re = store.loadTimeline("ch_home");
    await tick(500);
    await re;
    expect(store.useApp.getState().phases.ghost).toBeUndefined();
    expect(store.useApp.getState().streams.ghost).toBeUndefined();
  });
});
