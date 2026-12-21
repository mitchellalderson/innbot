// What we rely on in the SDK's threads: they end after a week of quiet (we then recap the recent posts),
// and a run is woken by a poke that names only its thread. No network, model or Dev Server.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db, initDb, schema } from "../src/db/client";
import { inWs } from "../src/db/scope";
import { createAgent } from "../src/services/agents";
import { channelConversation, createRun, finishRun } from "../src/services/runs";
import { THREAD_LAPSE_MS, threadLapsed } from "../src/services/sessions";
import { actorFromEvent, asSenderOf } from "../src/inngest/tenantMiddleware";
import { maybeActor } from "../src/lib/tenant";
import { SDK_TOOLS_OFF, withoutSdkTools } from "../src/inngest/tools";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

describe("thread lapse", () => {
  it("is lapsed only near the end of the idle week since the conversation's last run", async () => {
    const a = await createAgent({ name: "Lapse" });
    const conv = await channelConversation(a.dmChannelId, a.id);
    const first = await createRun({ conversationId: conv.id, channelId: a.dmChannelId, agentId: a.id });
    const now = await createRun({ conversationId: conv.id, channelId: a.dmChannelId, agentId: a.id });
    expect(await threadLapsed(conv.id, now.id)).toBe(false); // nothing finished before
    await finishRun(first.id, "completed");
    const ended = (await db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, first.id))))[0]!.endedAt!;
    expect(await threadLapsed(conv.id, now.id, new Date(ended.getTime() + THREAD_LAPSE_MS - 1))).toBe(false);
    expect(await threadLapsed(conv.id, now.id, new Date(ended.getTime() + THREAD_LAPSE_MS))).toBe(true);
  });
});

describe("who an agent run acts for", () => {
  const message = (userId: string) => ({ name: "innbot/message.sent", data: { actor: { orgId: "ws_x", initiatorUserId: userId, role: "member" }, conversationId: "conv_x" } });
  const poke = { name: "agent/thread.poke", data: { agent: "innbot/worker", thread: "conv_x", pokeId: "p1", seq: 3 } };

  it("acts as nobody from the poke alone: it names a thread, not a sender", () => {
    expect(actorFromEvent(poke)).toBeNull();
    expect(actorFromEvent({ name: "inngest/function.failed", data: { event: poke } })).toBeNull();
  });

  it("acts as the sender of the message the SDK hands the run", () => {
    expect(asSenderOf(message("usr_bo"), () => maybeActor())).toMatchObject({ orgId: "ws_x", userId: "usr_bo" });
    const handOff = { name: "agent/message", data: { agent: "innbot/worker", thread: "conv_x", content: message("usr_ann").data } };
    expect(asSenderOf(handOff, () => maybeActor())).toMatchObject({ userId: "usr_ann" });
  });
});

describe("SDK tools we turn off", () => {
  it("are claimed, so the SDK doesn't add them, but never reach the model", () => {
    const tools = withoutSdkTools({ mine: 1 });
    for (const name of SDK_TOOLS_OFF) expect(Object.hasOwn(tools, name)).toBe(true);
    expect({ ...tools }).toEqual({ mine: 1 });
  });
});
