import { Hono } from "hono";
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { CreateChannelBody, SendMessageBody, UpdateChannelBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, owned, tenant } from "../db/scope";
import { newId } from "../lib/ids";
import { parseMentions } from "../lib/routing";
import { defaultAgentRow } from "../services/agents";
import {
  ACTIVE_RUN,
  activeRunsIn,
  createPost,
  getChannel,
  getChannelRow,
  joinChannel,
  listChannels,
  publishChannel,
  timelinePosts,
} from "../services/channels";
import { deliverPost } from "../services/dispatch";
import { toApproval, toBatch, toOutbox, toPost, toSecretRequest, toWait, toWorkCard } from "../services/map";
import { createConversation } from "../services/runs";
import { send, TOPIC_SUMMARIZE } from "../inngest/client";
import { bad, body, conflict, HttpError, notFound } from "./http";
import { FileError, filesForMessage, recordUses } from "../services/files";
import { currentUserId } from "../lib/currentUser";

const ensureUniqueSlug = async (slug: string, except?: string) => {
  const [row] = await db().select().from(schema.channels).where(mine(schema.channels, eq(schema.channels.slug, slug)));
  if (row && row.id !== except) throw conflict(`#${slug} already exists.`);
};

export const channelsApi = new Hono()
  .get("/channels", async (c) => c.json(await listChannels()))
  .post("/channels", async (c) => {
    const b = await body(c, CreateChannelBody);
    await ensureUniqueSlug(b.slug);
    const home = await defaultAgentRow();
    const id = newId("chn");
    await db().insert(schema.channels).values({ ...owned(), id, kind: "topic", slug: b.slug, title: b.title, instructions: b.instructions ?? null, leadAgentId: b.leadAgentId ?? home?.id ?? null });
    // The default agent is always present.
    const members = new Set([home?.id, b.leadAgentId, ...(b.memberAgentIds ?? [])].filter((x): x is string => !!x));
    for (const m of members) await db().insert(schema.channelMembers).values({ ...tenant(), channelId: id, agentId: m }).onConflictDoNothing();
    await publishChannel(id);
    return c.json(await getChannel(id));
  })
  .patch("/channels/:id", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, UpdateChannelBody);
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    if (b.slug && ch.kind === "topic") await ensureUniqueSlug(b.slug, id);
    await db()
      .update(schema.channels)
      .set({
        ...(b.slug !== undefined && ch.kind === "topic" ? { slug: b.slug } : {}),
        ...(b.title !== undefined ? { title: b.title } : {}),
        ...(b.instructions !== undefined ? { instructions: b.instructions } : {}),
        ...(b.leadAgentId !== undefined ? { leadAgentId: b.leadAgentId } : {}),
        ...(b.agentWakes !== undefined ? { agentWakes: b.agentWakes } : {}),
        ...(b.letAgentsDecide !== undefined ? { letAgentsDecide: b.letAgentsDecide } : {}),
        ...(b.archived !== undefined ? { archived: b.archived } : {}),
        ...(b.workingFolder !== undefined ? { workingFolder: b.workingFolder } : {}),
      })
      .where(mine(schema.channels, eq(schema.channels.id, id)));
    // Making an agent lead makes it join.
    if (b.leadAgentId) await joinChannel(id, b.leadAgentId);
    for (const m of b.memberAgentIds ?? []) await joinChannel(id, m);
    await publishChannel(id);
    return c.json(await getChannel(id));
  })
  .post("/channels/:id/members", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, z.object({ agentIds: z.array(z.string()) }));
    if (!(await getChannelRow(id))) throw notFound("Channel");
    for (const a of b.agentIds) await joinChannel(id, a);
    return c.json(await getChannel(id));
  })
  .get("/channels/:id/timeline", async (c) => {
    const id = c.req.param("id");
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
    const { posts, hasMore } = await timelinePosts(id, c.req.query("before") ?? null, limit);
    const d = db();
    const since = posts[0] ? new Date(posts[0].createdAt) : new Date(0);
    // Topic channels show posts, not tool calls (§8.3).
    let workCards: ReturnType<typeof toWorkCard>[] = [];
    if (ch.kind !== "topic") {
      const cards = await d.select().from(schema.workCards).where(inWs(schema.workCards, eq(schema.workCards.channelId, id), gte(schema.workCards.startedAt, since)));
      const calls = cards.length ? await d.select().from(schema.toolCalls).where(inWs(schema.toolCalls, inArray(schema.toolCalls.workCardId, cards.map((x) => x.id)))) : [];
      workCards = cards.map((w) => toWorkCard(w, calls)).filter((w) => w.calls.length > 0);
    }
    const batches = await d.select().from(schema.subagentBatches).where(inWs(schema.subagentBatches, eq(schema.subagentBatches.channelId, id), gte(schema.subagentBatches.createdAt, since)));
    const approvals = await d.select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.channelId, id), or(eq(schema.approvals.status, "pending"), gte(schema.approvals.createdAt, since))));
    const secretRequests = await d.select().from(schema.secretRequests).where(inWs(schema.secretRequests, eq(schema.secretRequests.channelId, id), or(eq(schema.secretRequests.status, "pending"), gte(schema.secretRequests.createdAt, since))));
    const outbox = await d.select().from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.channelId, id), eq(schema.outbox.status, "queued")));
    const convs = await d.select({ id: schema.conversations.id }).from(schema.conversations).where(inWs(schema.conversations, eq(schema.conversations.channelId, id)));
    const waits = convs.length ? await d.select().from(schema.waits).where(inWs(schema.waits, inArray(schema.waits.conversationId, convs.map((x) => x.id)), eq(schema.waits.status, "waiting"))) : [];
    return c.json({
      posts,
      workCards,
      batches: batches.map(toBatch),
      approvals: approvals.map(toApproval),
      secretRequests: secretRequests.map(toSecretRequest),
      outbox: outbox.map(toOutbox),
      waits: waits.map(toWait),
      activeRuns: await activeRunsIn(id),
      hasMore,
    });
  })
  .post("/channels/:id/messages", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, SendMessageBody);
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    if (ch.archived) throw bad("This channel is archived.");
    // Idempotent retry ("Not sent" → Retry).
    const [existing] = await db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.channelId, id), eq(schema.posts.clientId, b.clientId)));
    if (existing) return c.json({ post: toPost(existing), queuedFor: [], startedRuns: [] });
    if (!b.text.trim() && !b.fileIds?.length) throw bad("Write a message or attach a file.");
    const files = await filesForMessage(b.fileIds ?? [], currentUserId()).catch((e) => {
      throw e instanceof FileError ? new HttpError(e.status, e.status === 404 ? "not_found" : e.status === 413 ? "too_large" : "bad_request", e.message) : e;
    });
    const agents = await db().select({ id: schema.agents.id, slug: schema.agents.slug }).from(schema.agents).where(mine(schema.agents, eq(schema.agents.deleted, false)));
    const post = await createPost({
      channelId: id,
      kind: "user",
      text: b.text,
      mentions: parseMentions(b.text, agents),
      quotePostId: b.quotePostId ?? null,
      clientId: b.clientId,
      attachments: files.map((f) => ({ type: "file" as const, fileId: f.id, name: f.name, mime: f.mime, size: f.size, kind: f.kind })),
    });
    if (files.length) await recordUses(files.map((f) => f.id), id, post.id);
    const routed = await deliverPost(post);
    return c.json({ post, ...routed });
  })
  .post("/channels/:id/new-topic", async (c) => {
    const id = c.req.param("id");
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    const convs = await db().select().from(schema.conversations).where(inWs(schema.conversations, eq(schema.conversations.channelId, id), eq(schema.conversations.kind, "channel")));
    if (convs.some((x) => x.busy)) throw conflict("Work is running here. Stop it or wait for it to finish.");
    // A fresh conversation (and Inngest thread) per agent; the old ones keep their history. Each new
    // session starts with a carry-over of the last (§5.1), written in the background.
    const divider = await createPost({ channelId: id, kind: "session_divider", text: "New topic\n\nSummarising the last topic…" });
    const seen = new Set<string>();
    const sessionIds: string[] = [];
    for (const conv of convs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
      if (seen.has(conv.agentId)) continue;
      seen.add(conv.agentId);
      const fresh = await createConversation({ channelId: id, agentId: conv.agentId, kind: "channel" });
      await db().update(schema.sessions).set({ reason: "new_topic" }).where(inWs(schema.sessions, eq(schema.sessions.id, fresh.currentSessionId!)));
      // The catch-up digest starts after the divider, so the old topic isn't replayed as new posts.
      await db().update(schema.conversations).set({ lastSeenPostId: divider.id }).where(inWs(schema.conversations, eq(schema.conversations.id, fresh.id)));
      sessionIds.push(fresh.currentSessionId!);
    }
    await send({ name: TOPIC_SUMMARIZE, data: { channelId: id, sessionIds }, id: `topic-${divider.id}` });
    return c.json({ ok: true });
  })
  .post("/channels/:id/read", async (c) => {
    const id = c.req.param("id");
    const [last] = await db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.channelId, id))).orderBy(desc(schema.posts.id)).limit(1);
    await db().update(schema.channels).set({ lastReadPostId: last?.id ?? null }).where(mine(schema.channels, eq(schema.channels.id, id)));
    await publishChannel(id);
    const ch = await getChannelRow(id);
    if (ch?.agentId) {
      const { publishAgent } = await import("../services/agents");
      await publishAgent(ch.agentId);
    }
    return c.json({ ok: true });
  })
  .post("/channel-suggestions/:id", async (c) => {
    const b = await body(c, z.object({ accept: z.boolean(), move: z.array(z.string()).default([]) }));
    const [s] = await db().select().from(schema.channelSuggestions).where(inWs(schema.channelSuggestions, eq(schema.channelSuggestions.id, c.req.param("id"))));
    if (!s) throw notFound("Suggestion");
    if (s.status !== "pending") throw conflict("Already answered.");
    if (!b.accept) {
      await db().update(schema.channelSuggestions).set({ status: "declined" }).where(inWs(schema.channelSuggestions, eq(schema.channelSuggestions.id, s.id)));
      return c.json({ channel: null });
    }
    let slug = s.slug;
    for (let i = 2; (await db().select().from(schema.channels).where(mine(schema.channels, eq(schema.channels.slug, slug)))).length; i++) slug = `${s.slug}-${i}`;
    const home = await defaultAgentRow();
    const id = newId("chn");
    await db().insert(schema.channels).values({ ...owned(), id, kind: "topic", slug, title: s.title, leadAgentId: s.agentId });
    for (const m of new Set([home?.id, s.agentId].filter((x): x is string => !!x))) await db().insert(schema.channelMembers).values({ ...tenant(), channelId: id, agentId: m }).onConflictDoNothing();
    await db().update(schema.channelSuggestions).set({ status: "accepted" }).where(inWs(schema.channelSuggestions, eq(schema.channelSuggestions.id, s.id)));
    for (const m of b.move) {
      if (m === "conversation" && s.conversationId) await moveConversation(s.conversationId, id);
      else await db().update(schema.routines).set({ postToChannelId: id }).where(mine(schema.routines, eq(schema.routines.id, m)));
    }
    await publishChannel(id);
    return c.json({ channel: await getChannel(id) });
  })
  .post("/conversations/:id/move", async (c) => {
    const b = await body(c, z.object({ toChannelId: z.string() }));
    await moveConversation(c.req.param("id"), b.toChannelId);
    return c.json({ ok: true });
  });

/** Moves a conversation into a topic channel: a marker stays behind, an arrival post lands (§2.2). */
export const moveConversation = async (convId: string, toChannelId: string) => {
  const d = db();
  const [conv] = await d.select().from(schema.conversations).where(inWs(schema.conversations, eq(schema.conversations.id, convId)));
  if (!conv) throw notFound("Conversation");
  const to = await getChannelRow(toChannelId);
  if (!to || to.kind !== "topic") throw bad("Conversations move into topic channels only.");
  const running = await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.conversationId, convId), inArray(schema.runs.status, ACTIVE_RUN)));
  if (running.length) throw conflict("Work is running in this conversation.");
  const from = await getChannelRow(conv.channelId);
  const tainted = (await d.select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.conversationId, convId), eq(schema.posts.tainted, true))).limit(1)).length > 0;
  await d.update(schema.conversations).set({ channelId: toChannelId }).where(inWs(schema.conversations, eq(schema.conversations.id, convId)));
  await joinChannel(toChannelId, conv.agentId);
  await createPost({ channelId: conv.channelId, kind: "moved_marker", text: `Moved to #${to.slug}`, attachments: [{ type: "pointer", channelId: toChannelId, label: `#${to.slug}` }] });
  await createPost({
    channelId: toChannelId,
    kind: "system",
    text: `Conversation moved here from ${from?.kind === "topic" ? `#${from.slug}` : from?.title ?? "a chat"}`,
    authorAgentId: conv.agentId,
    tainted, // taint travels with moved conversations
    attachments: [{ type: "pointer", channelId: conv.channelId, label: "Where it started" }],
  });
};
