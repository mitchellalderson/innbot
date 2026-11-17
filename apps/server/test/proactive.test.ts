// Proactive help: routine offers, the away brief and "New topic?" hints. Model mocked; no network.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const oneShot = vi.fn();
vi.mock("../src/inngest/models", async (orig) => ({ ...(await orig<object>()), oneShot: (o: unknown) => oneShot(o) }));
const decide = vi.fn();
vi.mock("../src/inngest/decisions", async (orig) => ({ ...(await orig<object>()), decide: (o: unknown) => decide(o) }));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

import { eq } from "drizzle-orm";
import { db, initDb, schema } from "../src/db/client";
import { owned, tenant } from "../src/db/scope";
import { LOCAL_ACTOR } from "../src/lib/tenant";
import { updateSettings } from "../src/services/settings";
import {
  acceptRoutineOffer,
  acceptableIdea,
  awayBriefDue,
  dismissTopicShift,
  maybeHintTopicShift,
  maybeOfferRoutine,
  notePresence,
  postAwayBrief,
} from "../src/services/proactive";

const NOW = new Date("2026-11-17T09:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000);
let n = 0;
const post = (channelId: string, kind: string, text: string, createdAt: Date) =>
  db().insert(schema.posts).values({ ...tenant(), id: `post_${String(++n).padStart(4, "0")}`, channelId, kind, text, createdAt, authorUserId: kind === "user" ? LOCAL_ACTOR.userId : null }).returning();

beforeAll(async () => {
  await initDb({ url: "memory://" });
  await updateSettings({ timezone: "UTC" });
  const d = db();
  await d.insert(schema.channels).values([
    { ...owned(), id: "chn_home", kind: "home", title: "Home" },
    { ...owned(), id: "chn_dm", kind: "dm", title: "Scout" },
  ]);
  await d.insert(schema.agents).values([
    { ...owned(), id: "agt_chief", slug: "chief", name: "Chief of Staff", isDefault: true, avatar: { seed: "c", color: "x" }, dmChannelId: "chn_home" },
    { ...owned(), id: "agt_scout", slug: "scout", name: "Scout", avatar: { seed: "s", color: "x" }, dmChannelId: "chn_dm" },
  ]);
});
beforeEach(() => {
  oneShot.mockReset();
  decide.mockReset();
});

describe("routine offers", () => {
  const idea = { repeats: true, times: 4, pattern: "HN digest", name: "Hacker News digest", prompt: "Summarise the top Hacker News stories about AI agents.", cron: "0 9 * * 1-5", agent: "@scout" };

  it("accepts only a strict, valid idea that wasn't offered before", () => {
    expect(acceptableIdea(idea, new Set())).toBe("hn-digest");
    expect(acceptableIdea(idea, new Set(["hn-digest"]))).toBeNull(); // dismissed patterns never come back
    expect(acceptableIdea({ ...idea, times: 2 }, new Set())).toBeNull();
    expect(acceptableIdea({ ...idea, cron: "every morning" }, new Set())).toBeNull();
  });

  it("offers once per conversation per day, and accepting creates the routine", async () => {
    for (let i = 0; i < 4; i++) await post("chn_dm", "user", `Give me today's Hacker News stories about AI agents (${i})`, ago(24 * (i + 1)));
    await db().insert(schema.runs).values({ ...tenant(), id: "run_r", conversationId: "cv_r", channelId: "chn_dm", agentId: "agt_scout", configVersion: 1, initiatorUserId: LOCAL_ACTOR.userId, autonomy: "mostly", status: "completed" });
    oneShot.mockResolvedValue(idea);
    expect(await maybeOfferRoutine("run_r", NOW)).toBe(true);
    expect(await maybeOfferRoutine("run_r", NOW)).toBe(false);
    expect(oneShot).toHaveBeenCalledTimes(1);

    const [offer] = await db().select().from(schema.proactiveOffers).where(eq(schema.proactiveOffers.kind, "routine"));
    const accepted = await acceptRoutineOffer(offer!.id);
    expect(accepted.status).toBe("accepted");
    const [routine] = await db().select().from(schema.routines).where(eq(schema.routines.id, accepted.routineId!));
    expect(routine).toMatchObject({ agentId: "agt_scout", name: "Hacker News digest", trigger: { type: "repeating", cron: "0 9 * * 1-5" } });
    expect((await acceptRoutineOffer(offer!.id)).routineId).toBe(routine!.id); // idempotent
  });
});

describe("while you were away", () => {
  it("is due once per local day, after 8 hours away", () => {
    expect(awayBriefDue(ago(9), null, NOW, "UTC")).toBe(true);
    expect(awayBriefDue(ago(7), null, NOW, "UTC")).toBe(false);
    expect(awayBriefDue(ago(9), "2026-11-17", NOW, "UTC")).toBe(false);
    expect(awayBriefDue(null, null, NOW, "UTC")).toBe(false);
  });

  it("notes presence and returns the window only on the day's first return", async () => {
    expect(await notePresence(ago(10))).toBeNull(); // first sighting
    expect((await notePresence(NOW))?.toISOString()).toBe(ago(10).toISOString());
    expect(await notePresence(new Date(NOW.getTime() + 60_000))).toBeNull();
  });

  it("skips when nothing happened, and briefs in Home from host records", async () => {
    oneShot.mockResolvedValue({ done: ["Scout shared today's stories."], failed: ["Made up failure"], routines: [] });
    expect(await postAwayBrief(new Date(Date.now() + 3600_000))).toBeNull();
    expect(oneShot).not.toHaveBeenCalled();
    await db().insert(schema.runs).values({ ...tenant(), id: "run_b", conversationId: "cv_b", channelId: "chn_dm", agentId: "agt_scout", configVersion: 1, initiatorUserId: LOCAL_ACTOR.userId, autonomy: "mostly", status: "completed", endedAt: new Date() });
    await db().insert(schema.posts).values({ ...tenant(), id: "post_b", channelId: "chn_dm", kind: "agent", text: "Here are today's stories.", runId: "run_b", authorAgentId: "agt_scout" });
    const id = await postAwayBrief(new Date(Date.now() - 3600_000));
    const [brief] = await db().select().from(schema.posts).where(eq(schema.posts.id, id!));
    expect(brief).toMatchObject({ channelId: "chn_home", kind: "agent", authorAgentId: "agt_chief" });
    expect(brief!.text).toBe("**While you were away**\n\n**Done**\n- Scout shared today's stories."); // nothing invented
    expect(brief!.attachments).toContainEqual(expect.objectContaining({ type: "pointer", channelId: "chn_dm" }));
  });
});

describe("new topic hints", () => {
  it("waits for 6 exchanges, hints once per topic, never switches", async () => {
    for (let i = 0; i < 5; i++) {
      await post("chn_home", "user", `About the launch plan, point ${i}`, ago(5 - i * 0.1));
      await post("chn_home", "agent", `Noted, launch point ${i}.`, ago(5 - i * 0.1 - 0.05));
    }
    const [early] = await post("chn_home", "user", "And the launch date?", ago(4));
    expect(await maybeHintTopicShift(early!.id, NOW)).toBe(false);
    expect(decide).not.toHaveBeenCalled();

    decide.mockResolvedValue({ via: "decisions", model: "test", answers: { newSubject: { type: "noul", noul: 0.9 } } });
    const [shift] = await post("chn_home", "user", "Unrelated: can you book me a dentist?", ago(3));
    expect(await maybeHintTopicShift(shift!.id, NOW)).toBe(true);
    const [again] = await post("chn_home", "user", "Also find a plumber", ago(2));
    expect(await maybeHintTopicShift(again!.id, NOW)).toBe(false); // one hint per topic

    const [hint] = await db().select().from(schema.proactiveOffers).where(eq(schema.proactiveOffers.kind, "topic_shift"));
    expect((await dismissTopicShift(hint!.id)).status).toBe("dismissed");
    expect(await db().select().from(schema.posts).where(eq(schema.posts.kind, "session_divider"))).toHaveLength(0);
  });

  it("stays off when the setting is off", async () => {
    await updateSettings({ topicShiftHints: false, suggestRoutines: false });
    const [p] = await post("chn_home", "user", "Something else entirely", ago(1));
    expect(await maybeHintTopicShift(p!.id, NOW)).toBe(false);
    expect(await maybeOfferRoutine("run_r", new Date(NOW.getTime() + 86_400_000))).toBe(false);
    expect(oneShot).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });
});
