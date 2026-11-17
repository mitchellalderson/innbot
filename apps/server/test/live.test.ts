import { describe, expect, it, vi } from "vitest";
import type { StreamEvent } from "@innbot/shared";
import { liveApi } from "../src/api/live";
import { Bus } from "../src/lib/bus";
import { LIVE_TOPICS } from "../src/lib/realtime";

const delta = (runId: string, text: string): StreamEvent => ({ type: "run.delta", runId, channelId: "ch_1", text });

describe("live publish adapter", () => {
  it("sends each event to the workspace channel on its family topic, in order", async () => {
    const sent: [string, string, unknown][] = [];
    const bus = new Bus(async (ch, topic, data) => void sent.push([ch, topic, (data as StreamEvent).type]), () => "innbot:w1");
    bus.publish(delta("r1", "Hi"));
    bus.publish({ type: "run.phase", runId: "r1", channelId: "ch_1", agentId: "a1", phase: "thinking", detail: null, startedAt: "t" });
    bus.publish({ type: "approval.updated", approval: {} as never });
    bus.publish({ type: "channel.updated", channel: {} as never });
    bus.publish({ type: "post.created", post: {} as never });
    await bus.flush();
    expect(sent).toEqual([
      ["innbot:w1", "stream", "run.delta"],
      ["innbot:w1", "runs", "run.phase"],
      ["innbot:w1", "inbox", "approval.updated"],
      ["innbot:w1", "workspace", "channel.updated"],
      ["innbot:w1", "posts", "post.created"],
    ]);
  });

  it("collapses waiting deltas for a run to the newest text", async () => {
    const texts: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const bus = new Bus(async (_ch, _t, data) => {
      texts.push((data as { text?: string }).text ?? "");
      await gate;
    }, () => "c");
    bus.publish(delta("r1", "a")); // goes out at once and holds the line
    bus.publish(delta("r1", "ab"));
    bus.publish(delta("r2", "x"));
    bus.publish(delta("r1", "abc"));
    release();
    await bus.flush();
    expect(texts).toEqual(["a", "abc", "x"]);
  });
});

describe("GET /live/token", () => {
  const issue = vi.fn(async (_ch: string, _topics: string[]) => ({ key: "jwt", apiBaseUrl: "http://localhost:8288" }));
  const app = liveApi(issue, () => "innbot:w1");

  it("scopes the token to this workspace's channel and every live topic", async () => {
    const res = await app.request("/live/token?channel=innbot:other");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ key: "jwt", channel: "innbot:w1", topics: [...LIVE_TOPICS] });
    expect(issue).toHaveBeenLastCalledWith("innbot:w1", [...LIVE_TOPICS]);
  });

  it("narrows to asked-for topics and refuses unknown ones", async () => {
    const ok = await app.request("/live/token?topics=posts,stream");
    expect(((await ok.json()) as { topics: string[] }).topics).toEqual(["posts", "stream"]);
    const bad = await app.request("/live/token?topics=posts,secrets");
    expect(bad.status).toBe(400);
    expect(issue).toHaveBeenCalledTimes(2);
  });
});
