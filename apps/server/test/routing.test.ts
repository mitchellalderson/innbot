import { describe, expect, it, vi } from "vitest";
import { decideRecipients, parseMentions, type RelevancePick, type RoutingChannel } from "../src/lib/routing";
import { pickRelevant, type RosterEntry } from "../src/services/router";

const oneShot = vi.hoisted(() => vi.fn());
vi.mock("../src/inngest/models", () => ({ oneShot }));

const topic = (over: Partial<RoutingChannel> = {}): RoutingChannel => ({
  kind: "topic",
  ownerAgentId: null,
  leadAgentId: "lead",
  defaultAgentId: "home",
  memberIds: ["home", "lead", "a", "b"],
  agentWakes: false,
  replyMode: "one",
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
});

const pick = (agentId: string, score: number): RelevancePick => ({ agentId, score, reason: `${agentId} fits` });
const ids = (d: { wake: { agentId: string }[] }) => d.wake.map((w) => w.agentId);

describe("reply when relevant", () => {
  it("one agent: the most relevant replies, and the lead wins ties", () => {
    const d = decideRecipients(topic(), user(), 0, [pick("a", 2), pick("b", 3)]);
    expect(ids(d)).toEqual(["b"]);
    expect(d.routed).toBe(true);
    expect(d.reasons).toEqual({ b: "b fits" });
    expect(ids(decideRecipients(topic(), user(), 0, [pick("a", 3), pick("lead", 3)]))).toEqual(["lead"]);
  });
  it("every relevant agent: most relevant first, at most 3, members only", () => {
    const ch = topic({ replyMode: "every", memberIds: ["home", "lead", "a", "b", "c", "d"] });
    const d = decideRecipients(ch, user(), 0, [pick("a", 1), pick("b", 3), pick("x", 3), pick("c", 2), pick("d", 2)]);
    expect(ids(d)).toEqual(["b", "c", "d"]);
  });
  it("a failed or empty call falls back to the lead", () => {
    expect(ids(decideRecipients(topic(), user(), 0, null))).toEqual(["lead"]);
    expect(ids(decideRecipients(topic(), user(), 0, []))).toEqual(["lead"]);
  });
  it("an agent with it off replies only when @mentioned, even as lead", () => {
    const ch = topic({ quietIds: ["a", "lead"] });
    expect(ids(decideRecipients(ch, user(), 0, [pick("a", 3)]))).toEqual([]);
    expect(ids(decideRecipients(ch, user(), 0, [pick("a", 3), pick("b", 1)]))).toEqual(["b"]);
    expect(ids(decideRecipients(ch, user(["a"]), 0, [pick("b", 3)]))).toEqual(["a"]);
  });
});

describe("relevance call", () => {
  const roster: RosterEntry[] = [
    { id: "id-scout", slug: "scout", name: "Scout", about: "Finds leads", quiet: false },
    { id: "id-analyst", slug: "analyst", name: "Analyst", about: "Crunches numbers", quiet: false },
  ];
  it("maps slugs to ids and drops unknowns; sends names and roles", async () => {
    oneShot.mockResolvedValueOnce({ agents: [{ slug: "@analyst", score: 3, reason: "Revenue numbers." }, { slug: "ghost", score: 3, reason: "x" }] });
    expect(await pickRelevant("Q3 revenue?", roster)).toEqual([{ agentId: "id-analyst", score: 3, reason: "Revenue numbers." }]);
    expect(oneShot.mock.calls[0]![0].prompt).toContain("analyst (Analyst): Crunches numbers");
  });
  it("returns null on failure or timeout, so the lead answers", async () => {
    oneShot.mockRejectedValueOnce(new Error("down"));
    expect(await pickRelevant("hi", roster)).toBeNull();
    vi.useFakeTimers();
    oneShot.mockReturnValueOnce(new Promise(() => {}));
    const p = pickRelevant("hi", roster, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toBeNull();
    vi.useRealTimers();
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

describe("channel reply rule", () => {
  const picks: RelevancePick[] = [{ agentId: "a", score: 3, reason: "bug report" }];
  it("outside the rule nobody replies; a failed call still falls back to the lead", () => {
    const ch = topic({ hasReplyRule: true });
    expect(decideRecipients(ch, user(), 0, picks).wake).toEqual([{ agentId: "a", hops: 0 }]);
    const out = decideRecipients(ch, user(), 0, []);
    expect(out).toMatchObject({ wake: [], outsideRule: true });
    expect(decideRecipients(ch, user(), 0, null).wake).toEqual([{ agentId: "lead", hops: 0 }]);
    expect(decideRecipients(ch, user(["b"]), 0, []).wake).toEqual([{ agentId: "b", hops: 0 }]);
  });
  it("the judge gets the rule as well as the roles", async () => {
    oneShot.mockResolvedValueOnce({ agents: [] });
    await pickRelevant("hi", [{ id: "x", slug: "scout", name: "Scout", about: "Social", quiet: false }], 1000, "Reply to bug reports");
    expect(oneShot.mock.lastCall![0].system).toContain('reply rule set by the user: "Reply to bug reports"');
  });
});

describe("relevance call speed and inputs", () => {
  it("sends one-line descriptions, never personas, with reasoning off and a short answer", async () => {
    oneShot.mockResolvedValueOnce({ agents: [] });
    await pickRelevant("Who mentioned us on X?", [
      { id: "s", slug: "scout", name: "Scout", about: "Social listening: what people say about us", quiet: false },
      { id: "c", slug: "chief", name: "Chief of Staff", about: "Plans and coordinates the team", chief: true, quiet: false },
    ]);
    const call = oneShot.mock.lastCall![0];
    expect(call).toMatchObject({ reasoning: false, maxTokens: 200 });
    expect(call.prompt).toContain("scout (Scout): Social listening: what people say about us");
    expect(call.prompt).toContain("chief (Chief of Staff, chief): Plans");
    expect(call.system).toContain("The chief coordinates; pick it only for planning or cross-team asks.");
  });
});
