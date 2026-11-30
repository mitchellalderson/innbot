// The SDK ends a thread after 12 quiet hours (agents.25); past 11 hours since a conversation's last run
// we recap the recent posts. No network, model or Dev Server.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db, initDb, schema } from "../src/db/client";
import { inWs } from "../src/db/scope";
import { createAgent } from "../src/services/agents";
import { channelConversation, createRun, finishRun } from "../src/services/runs";
import { threadLapsed } from "../src/services/sessions";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

describe("thread lapse", () => {
  it("is lapsed only after 11 quiet hours since the conversation's last run", async () => {
    const a = await createAgent({ name: "Lapse" });
    const conv = await channelConversation(a.dmChannelId, a.id);
    const first = await createRun({ conversationId: conv.id, channelId: a.dmChannelId, agentId: a.id });
    const now = await createRun({ conversationId: conv.id, channelId: a.dmChannelId, agentId: a.id });
    expect(await threadLapsed(conv.id, now.id)).toBe(false); // nothing finished before
    await finishRun(first.id, "completed");
    const ended = (await db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, first.id))))[0]!.endedAt!;
    expect(await threadLapsed(conv.id, now.id, new Date(ended.getTime() + 10 * 3600_000))).toBe(false);
    expect(await threadLapsed(conv.id, now.id, new Date(ended.getTime() + 11 * 3600_000))).toBe(true);
  });
});

describe("forwarded starts (agents.25)", () => {
  it("finds the actor and message inside a thread forward and its failure wrapper", async () => {
    const { actorFromEvent } = await import("../src/inngest/tenantMiddleware");
    const msg = { name: "innbot/message.sent", data: { actor: { orgId: "ws_x", initiatorUserId: "usr_x", role: "member" }, conversationId: "conv_x" } };
    const forward = { name: "agent/thread.forward", data: { thread: "conv_x", events: [{ ...msg, seq: 1 }] } };
    expect(actorFromEvent(forward)).toMatchObject({ orgId: "ws_x", userId: "usr_x" });
    expect(actorFromEvent({ name: "inngest/function.failed", data: { event: forward } })).toMatchObject({ orgId: "ws_x", userId: "usr_x" });
  });
});
