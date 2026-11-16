import { describe, expect, it } from "vitest";
import { decideRecipients, parseMentions, type RoutingChannel } from "../src/lib/routing";

const topic = (over: Partial<RoutingChannel> = {}): RoutingChannel => ({
  kind: "topic",
  ownerAgentId: null,
  leadAgentId: "lead",
  defaultAgentId: "home",
  memberIds: ["home", "lead", "a", "b"],
  agentWakes: false,
  letAgentsDecide: false,
  ...over,
});
const user = (mentions: string[] = []) => ({ from: "user" as const, authorAgentId: null, mentions, hops: 0 });
const agentPost = (author: string, mentions: string[], hops = 0) => ({ from: "agent" as const, authorAgentId: author, mentions, hops });

describe("who answers", () => {
  it("lead answers a post that mentions nobody", () => {
    expect(decideRecipients(topic(), user(), 0).wake).toEqual([{ agentId: "lead", hops: 0 }]);
  });
  it("falls back to the default agent with no lead", () => {
    expect(decideRecipients(topic({ leadAgentId: null }), user(), 0).wake[0]!.agentId).toBe("home");
  });
  it("the owner answers in a DM", () => {
    const ch = topic({ kind: "dm", ownerAgentId: "a" });
    expect(decideRecipients(ch, user(), 0).wake).toEqual([{ agentId: "a", hops: 0 }]);
  });
  it("each mentioned agent answers and non-members join", () => {
    const d = decideRecipients(topic(), user(["a", "z"]), 0);
    expect(d.wake.map((w) => w.agentId)).toEqual(["a", "z"]);
    expect(d.joins).toEqual(["z"]);
  });
  it("user mentions always wake, even with wakes off and the hourly cap spent", () => {
    expect(decideRecipients(topic(), user(["a"]), 99).wake).toHaveLength(1);
  });
  it("let agents decide picks up to 3 members", () => {
    const d = decideRecipients(topic({ letAgentsDecide: true, memberIds: ["home", "lead", "a", "b", "c", "d"] }), user(), 0, ["a", "b", "c", "d", "x"]);
    expect(d.routed).toBe(true);
    expect(d.wake.map((w) => w.agentId)).toEqual(["a", "b", "c"]);
  });
  it("a failed router falls back to the lead", () => {
    expect(decideRecipients(topic({ letAgentsDecide: true }), user(), 0, null).wake[0]!.agentId).toBe("lead");
    expect(decideRecipients(topic({ letAgentsDecide: true }), user(), 0, ["nobody"]).wake[0]!.agentId).toBe("lead");
  });
});

describe("agent-to-agent wakes", () => {
  it("off by default: mentions start nothing and say nothing", () => {
    const d = decideRecipients(topic(), agentPost("lead", ["a"]), 0);
    expect(d.wake).toEqual([]);
    expect(d.blocked).toEqual([]);
  });
  it("on: the mentioned agent wakes one hop further", () => {
    const d = decideRecipients(topic({ agentWakes: true }), agentPost("lead", ["a"], 0), 0);
    expect(d.wake).toEqual([{ agentId: "a", hops: 1 }]);
  });
  it("allows 2 hops and blocks the third", () => {
    expect(decideRecipients(topic({ agentWakes: true }), agentPost("a", ["b"], 1), 0).wake).toEqual([{ agentId: "b", hops: 2 }]);
    const d = decideRecipients(topic({ agentWakes: true }), agentPost("b", ["a"], 2), 0);
    expect(d.wake).toEqual([]);
    expect(d.blocked[0]!.reason).toMatch(/hops/);
  });
  it("never wakes itself, and the same agent once per post", () => {
    const d = decideRecipients(topic({ agentWakes: true }), agentPost("a", ["a", "b", "b"], 0), 0);
    expect(d.wake.map((w) => w.agentId)).toEqual(["b"]);
  });
  it("caps agent-started runs at 6 per hour", () => {
    const d = decideRecipients(topic({ agentWakes: true }), agentPost("lead", ["a", "b"], 0), 5);
    expect(d.wake.map((w) => w.agentId)).toEqual(["a"]);
    expect(d.blocked).toEqual([{ agentId: "b", reason: "limit of 6 agent-started runs per hour" }]);
  });
  it("routine posts follow the same rules", () => {
    const d = decideRecipients(topic({ agentWakes: true }), { from: "routine", authorAgentId: "lead", mentions: ["a"], hops: 0 }, 0);
    expect(d.wake).toEqual([{ agentId: "a", hops: 1 }]);
  });
});

describe("parseMentions", () => {
  it("maps @slugs to ids, ignoring emails and unknowns", () => {
    const agents = [{ id: "1", slug: "scout" }, { id: "2", slug: "analyst" }];
    expect(parseMentions("hey @Scout and @analyst, mail me@scout.com, @nobody", agents)).toEqual(["1", "2"]);
  });
});
