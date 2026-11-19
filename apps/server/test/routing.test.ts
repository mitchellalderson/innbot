import { describe, expect, it, vi } from "vitest";
import { decideRecipients, parseMentions, type RelevancePick, type RoutingChannel } from "../src/lib/routing";
import { answerFrom } from "../src/lib/answer";
import { pickRelevant, type RosterEntry } from "../src/services/router";

const decide = vi.hoisted(() => vi.fn());
vi.mock("../src/inngest/decisions", () => ({ decide, yes: (a: { type: string; noul?: number } | undefined, t = 0.5) => a?.type === "noul" && (a.noul ?? 0) >= t }));
/** A decision-model answer: the choice plus each option's probability. */
const chose = (choice: string, probabilities: Record<string, number>, extra: Record<string, unknown> = {}) => ({ via: "decisions", model: "test", answers: { reply: { type: "choice", choice, probabilities }, ...extra } });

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
  it("a failed call falls back to the lead; a clear \"none\" means nobody replies", () => {
    expect(ids(decideRecipients(topic(), user(), 0, null))).toEqual(["lead"]);
    const none = decideRecipients(topic(), user(), 0, []);
    expect([ids(none), none.nothingFit]).toEqual([[], true]);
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
  it("asks the decision model to choose between the agents and none; maps the choice and runners-up", async () => {
    decide.mockResolvedValueOnce(chose("analyst", { analyst: 0.7, scout: 0.25, ghost: 0.5, none: 0.05 }));
    expect(await pickRelevant("Q3 revenue?", roster)).toEqual([
      { agentId: "id-analyst", score: 3, reason: "Crunches numbers" },
      { agentId: "id-scout", score: 1, reason: "Finds leads" },
    ]);
    const q = decide.mock.calls[0]![0].questions.reply;
    expect(q).toMatchObject({ type: "choice", criteria: { analyst: "Crunches numbers", scout: "Finds leads" } });
    expect(Object.keys(q.criteria)).toContain("none");
    decide.mockResolvedValueOnce(chose("none", { none: 0.9 }));
    expect(await pickRelevant("lunch is here", roster)).toEqual([]);
  });
  it("returns null on failure or timeout, so the lead answers", async () => {
    decide.mockRejectedValueOnce(new Error("down"));
    expect(await pickRelevant("hi", roster)).toBeNull();
    vi.useFakeTimers();
    decide.mockReturnValueOnce(new Promise(() => {}));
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
  it("the judge gets the rule as a yes/no; outside it nobody is picked", async () => {
    const one = [{ id: "x", slug: "scout", name: "Scout", about: "Social", quiet: false }];
    decide.mockResolvedValueOnce(chose("scout", { scout: 0.9 }, { rule: { type: "noul", noul: 0.1 } }));
    expect(await pickRelevant("hi", one, 1000, "Reply to bug reports")).toEqual([]);
    expect(decide.mock.lastCall![0].questions.rule.instructions).toContain('"Reply to bug reports"');
    decide.mockResolvedValueOnce(chose("scout", { scout: 0.9 }, { rule: { type: "noul", noul: 0.9 } }));
    expect(await pickRelevant("the export button is broken", one, 1000, "Reply to bug reports")).toHaveLength(1);
  });
});

describe("relevance call speed and inputs", () => {
  it("sends one-line descriptions, never personas; the chief only for planning", async () => {
    decide.mockResolvedValueOnce(chose("none", { none: 1 }));
    await pickRelevant("Who mentioned us on X?", [
      { id: "s", slug: "scout", name: "Scout", about: "Social listening: what people say about us", quiet: false },
      { id: "c", slug: "chief", name: "Chief of Staff", about: "Plans and coordinates the team", chief: true, quiet: false },
    ]);
    const c = decide.mock.lastCall![0].questions.reply.criteria;
    expect(c.scout).toBe("Social listening: what people say about us");
    expect(c.chief).toMatch(/^Coordinates the team: planning and cross-team asks only\. Plans/);
  });
});

describe("follow-ups in a channel", () => {
  it("the decision model sees the posts before the message", async () => {
    decide.mockResolvedValueOnce(chose("analyst", { analyst: 0.8 }));
    const roster: RosterEntry[] = [{ id: "id-analyst", slug: "analyst", name: "Analyst", about: "Audience insight", quiet: false }];
    await pickRelevant("sandboxed code execution for agents", roster, 1000, null, ["user: which segments care about sandboxes?", "analyst: Do you mean sandboxed code execution or a staging environment?"]);
    const call = decide.mock.lastCall![0];
    expect(call.state).toContain("analyst: Do you mean sandboxed code execution");
    expect(call.state).toContain("New message:\nsandboxed code execution for agents");
    expect(call.questions.reply.instructions).toMatch(/follows up on something an agent just said or asked/);
  });
});

describe("the reply a run posts", () => {
  const answer = "Inngest Sandboxes: isolated microVMs for agent code. ".repeat(10).trim();
  it("keeps the answer when the last turn is only an afterword", () => {
    expect(answerFrom([answer, "I saved the Sandboxes details to shared memory."], "I saved the Sandboxes details to shared memory.")).toBe(`${answer}\n\nI saved the Sandboxes details to shared memory.`);
  });
  it("is just the last turn when that is the answer", () => {
    expect(answerFrom(["Let me look that up.", answer], answer)).toBe(answer);
    expect(answerFrom(["Checking.", "Short answer."], "Short answer.")).toBe("Short answer.");
  });
});
