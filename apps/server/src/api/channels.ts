import { Hono } from "hono";
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { CreateChannelBody, SendMessageBody, UpdateChannelBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { editable, inWs, mine, ours, owned, tenant } from "../db/scope";
import { newId } from "../lib/ids";
import { parseMentions } from "../lib/routing";
import { defaultAgentRow, getAgentRow, mentionableAgents } from "../services/agents";
import {
  ACTIVE_RUN,
  activeRunsIn,
  addPeople,
  createPost,
  getChannel,
  getChannelRow,
  getOwnChannelRow,
  isTeamChannel,
  joinChannel,
  joinChannels,
  leaveChannel,
  listChannels,
  peopleIn,
  publishChannel,
  removePerson,
  systemNote,
  timelinePosts,
} from "../services/channels";
import { isMember, listPeople, namesOf } from "../services/people";
import { noteOutside, notifyMentioned, peopleMentioned } from "../services/mentions";
import { bus } from "../lib/bus";
import { actor, me } from "../lib/tenant";
import { deliverPost } from "../services/dispatch";
import { toApproval, toBatch, toOutbox, toPost, toSecretRequest, toWait, toWorkCard } from "../services/map";
import { bad, body, conflict, HttpError, notFound } from "./http";
import { FileError, filesForMessage, recordUses } from "../services/files";
import { currentUserId } from "../lib/currentUser";
import { markRead } from "../services/channelReads";
import { cutSession, maybeAutoCut } from "../services/sessions";
import { send, TOPIC_CHECK } from "../inngest/client";
import { topicToCheck } from "../services/proactive";

/** Only agents this user can use may lead or join a channel. */
const checkAgents = async (ids: (string | null | undefined)[]) => {
  for (const id of ids) if (id && !(await getAgentRow(id))) throw bad("Pick one of your agents.");
};

const ensureUniqueSlug = async (slug: string, except?: string) => {
  const [row] = await db().select().from(schema.channels).where(ours(schema.channels, eq(schema.channels.slug, slug)));
  if (row && row.id !== except) throw conflict(`#${slug} already exists.`);
};

export const channelsApi = new Hono()
  .get("/channels", async (c) => c.json(await listChannels()))
  .post("/channels", async (c) => {
    const b = await body(c, CreateChannelBody);
    await checkAgents([b.leadAgentId, ...(b.memberAgentIds ?? [])]);
    await ensureUniqueSlug(b.slug);
    const home = await defaultAgentRow();
    const id = newId("chn");
    await db().insert(schema.channels).values({ ...owned(), id, kind: "topic", slug: b.slug, title: b.title, instructions: b.instructions ?? null, leadAgentId: b.leadAgentId ?? home?.id ?? null });
    // The default agent is always present.
    const members = new Set([home?.id, b.leadAgentId, ...(b.memberAgentIds ?? [])].filter((x): x is string => !!x));
    for (const m of members) {
      if (m !== home?.id && !(await getAgentRow(m))) continue; // only agents you can use
      await db().insert(schema.channelMembers).values({ ...tenant(), channelId: id, agentId: m }).onConflictDoNothing();
    }
    if (b.memberUserIds?.length) await invite(id, b.memberUserIds);
    await publishChannel(id);
    return c.json(await getChannel(id));
  })
  .patch("/channels/:id", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, UpdateChannelBody);
    // Settings are the creator's; members invite people and agents (POST …/people, …/members).
    const ch = await getOwnChannelRow(id);
    if (!ch) throw (await getChannelRow(id)) ? new HttpError(403, "forbidden", "Only the person who made this channel can change it.") : notFound("Channel");
    await checkAgents([b.leadAgentId, ...(b.memberAgentIds ?? [])]);
    if (b.slug && ch.kind === "topic") await ensureUniqueSlug(b.slug, id);
    await db()
      .update(schema.channels)
      .set({
        ...(b.slug !== undefined && ch.kind === "topic" ? { slug: b.slug } : {}),
        ...(b.title !== undefined ? { title: b.title } : {}),
        ...(b.instructions !== undefined ? { instructions: b.instructions } : {}),
        ...(b.leadAgentId !== undefined ? { leadAgentId: b.leadAgentId } : {}),
        ...(b.agentWakes !== undefined ? { agentWakes: b.agentWakes } : {}),
        // letAgentsDecide stores the reply mode: true = every relevant agent replies.
        ...(b.replyMode !== undefined ? { letAgentsDecide: b.replyMode === "every" } : b.letAgentsDecide !== undefined ? { letAgentsDecide: b.letAgentsDecide } : {}),
        ...(b.replyRule !== undefined ? { replyRule: b.replyRule?.trim() || null } : {}),
        ...(b.archived !== undefined ? { archived: b.archived } : {}),
        ...(b.workingFolder !== undefined ? { workingFolder: b.workingFolder } : {}),
      })
      .where(editable(schema.channels, eq(schema.channels.id, id)));
    // Making an agent lead makes it join.
    if (b.leadAgentId) await joinChannel(id, b.leadAgentId);
    if (b.memberAgentIds?.length) await joinChannels(id, b.memberAgentIds);
    if (b.memberUserIds?.length) await invite(id, b.memberUserIds);
    await publishChannel(id);
    return c.json(await getChannel(id));
  })
  .post("/channels/:id/members", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, z.object({ agentIds: z.array(z.string()) }));
    if (!(await getChannelRow(id))) throw notFound("Channel");
    await checkAgents(b.agentIds);
    await joinChannels(id, b.agentIds);
    return c.json(await getChannel(id));
  })
  // Several agents out at once. The channel's editors remove anyone; others only agents they own.
  .post("/channels/:id/members/remove", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, z.object({ agentIds: z.array(z.string()).min(1).max(50) }));
    const ch = await getChannelRow(id);
    if (!ch || ch.kind !== "topic") throw notFound("Channel");
    if (b.agentIds.includes(ch.leadAgentId ?? "")) throw bad("Pick a new lead before removing the current one.");
    if (!(await getOwnChannelRow(id))) {
      const mineIds = new Set((await db().select({ id: schema.agents.id }).from(schema.agents).where(mine(schema.agents))).map((a) => a.id));
      if (b.agentIds.some((a) => !mineIds.has(a))) throw new HttpError(403, "forbidden", "You can only remove your own agents from this channel.");
    }
    await leaveChannel(id, b.agentIds);
    return c.json(await getChannel(id));
  })
  .get("/people", async (c) => c.json(await listPeople()))
  .post("/channels/:id/people", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, z.object({ userIds: z.array(z.string()).min(1) }));
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    if (ch.kind !== "topic") throw bad("Only channels hold several people. Home and DMs are yours alone.");
    await invite(id, b.userIds);
    await publishChannel(id);
    return c.json(await getChannel(id));
  })
  .delete("/channels/:id/people/:userId", async (c) => {
    const id = c.req.param("id");
    const userId = c.req.param("userId");
    const ch = await getChannelRow(id);
    if (!ch || ch.kind !== "topic") throw notFound("Channel");
    if (isTeamChannel(ch)) throw bad("Everyone in the workspace is in a team channel.");
    if (userId === ch.ownerUserId) throw bad("The person who made a channel can't leave it. Archive it instead.");
    if (userId !== me() && ch.ownerUserId !== me()) throw new HttpError(403, "forbidden", "Only the channel's creator can remove someone else.");
    // Tell them before they lose sight of it.
    await publishChannel(id);
    await removePerson(id, userId);
    const names = await namesOf([userId, me()]);
    await systemNote(id, userId === me() ? `${names.get(userId)} left` : `${names.get(me())} removed ${names.get(userId)}`);
    await publishChannel(id);
    return c.json({ ok: true });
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
    const secretRequests = await d.select().from(schema.secretRequests).where(inWs(schema.secretRequests, eq(schema.secretRequests.channelId, id), eq(schema.secretRequests.initiatorUserId, me()), or(eq(schema.secretRequests.status, "pending"), gte(schema.secretRequests.createdAt, since))));
    const outbox = await d.select().from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.channelId, id), eq(schema.outbox.initiatorUserId, me()), eq(schema.outbox.status, "queued")));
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
    // Home and DMs: a new session after a long break or at a new day, never mid-run (§5.1).
    await maybeAutoCut(ch);
    const files = await filesForMessage(b.fileIds ?? [], currentUserId()).catch((e) => {
      throw e instanceof FileError ? new HttpError(e.status, e.status === 404 ? "not_found" : e.status === 413 ? "too_large" : "bad_request", e.message) : e;
    });
    // @agent wakes it only if you can use it; @person notifies someone in this channel (nothing wakes).
    const agents = await mentionableAgents();
    const named = await peopleMentioned(ch, b.text);
    const mentionUserIds = named.here;
    const post = await createPost({
      channelId: id,
      kind: "user",
      text: b.text,
      mentionUserIds,
      mentions: parseMentions(b.text, agents),
      quotePostId: b.quotePostId ?? null,
      clientId: b.clientId,
      attachments: files.map((f) => ({ type: "file" as const, fileId: f.id, name: f.name, mime: f.mime, size: f.size, kind: f.kind })),
    });
    if (files.length) await recordUses(files.map((f) => f.id), id, post.id);
    if (mentionUserIds.length) notifyMentioned(ch, post, (await namesOf([me()])).get(me())!);
    await noteOutside(ch, named.outside);
    const routed = await deliverPost(post);
    // Home and DMs: check in the background whether this starts a new subject (a hint, never a switch).
    if ((ch.kind === "home" || ch.kind === "dm") && b.text.trim() && (await topicToCheck(post.id).catch(() => null))) {
      void send({ name: TOPIC_CHECK, data: { postId: post.id }, id: `topic-check-${post.id}` }).catch(() => undefined);
    }
    return c.json({ post, ...routed });
  })
  .post("/channels/:id/new-topic", async (c) => {
    const id = c.req.param("id");
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    if (!(await cutSession(id, "new_topic"))) throw conflict("Work is running here. Stop it or wait for it to finish.");
    return c.json({ ok: true });
  })
  .post("/channels/:id/read", async (c) => {
    const id = c.req.param("id");
    const ch = await getChannelRow(id);
    if (!ch) throw notFound("Channel");
    // Per user: only this user's marker moves, and only their live channel hears about it.
    await markRead(id);
    await publishChannel(id);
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
    for (let i = 2; (await db().select().from(schema.channels).where(ours(schema.channels, eq(schema.channels.slug, slug)))).length; i++) slug = `${s.slug}-${i}`;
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
  /** One conversation on its own: a delegate's or sub-agent's work, opened from a fan-out line (§9). */
  .get("/conversations/:id", async (c) => {
    const d = db();
    const id = c.req.param("id");
    const [conv] = await d.select().from(schema.conversations).where(inWs(schema.conversations, eq(schema.conversations.id, id)));
    if (!conv || !(await getChannelRow(conv.channelId))) throw notFound("Conversation");
    const [agent] = await d.select().from(schema.agents).where(inWs(schema.agents, eq(schema.agents.id, conv.agentId)));
    const posts = await d.select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.conversationId, id))).orderBy(schema.posts.id);
    const runs = await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.conversationId, id))).orderBy(desc(schema.runs.startedAt));
    const runIds = runs.map((r) => r.id);
    const cards = runIds.length ? await d.select().from(schema.workCards).where(inWs(schema.workCards, inArray(schema.workCards.runId, runIds))) : [];
    const calls = cards.length ? await d.select().from(schema.toolCalls).where(inWs(schema.toolCalls, inArray(schema.toolCalls.workCardId, cards.map((x) => x.id)))) : [];
    const batches = runIds.length ? await d.select().from(schema.subagentBatches).where(inWs(schema.subagentBatches, inArray(schema.subagentBatches.parentRunId, runIds))) : [];
    const approvals = await d.select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.conversationId, id)));
    const secretRequests = runIds.length
      ? await d.select().from(schema.secretRequests).where(inWs(schema.secretRequests, inArray(schema.secretRequests.runId, runIds), eq(schema.secretRequests.initiatorUserId, me())))
      : [];
    const slug = agent?.slug ?? "agent";
    return c.json({
      conversationId: id,
      title: `${slug}/${conv.label ?? slug}`,
      agentId: conv.agentId,
      posts: posts.map(toPost),
      workCards: cards.map((w) => toWorkCard(w, calls)).filter((w) => w.calls.length > 0),
      batches: batches.map(toBatch),
      approvals: approvals.map(toApproval),
      secretRequests: secretRequests.map(toSecretRequest),
      activeRunId: runs.find((r) => ACTIVE_RUN.includes(r.status))?.id ?? null,
    });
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

/** Invites workspace members to a topic channel, with a note and a notification for each. */
const invite = async (channelId: string, userIds: string[]) => {
  const ch = await getChannelRow(channelId);
  if (!ch) throw notFound("Channel");
  const already = new Set((await peopleIn([ch])).get(ch.id) ?? []);
  const fresh = [...new Set(userIds)].filter((u) => !already.has(u));
  for (const u of fresh) if (!(await isMember(u))) throw bad("Invite only people in this workspace.");
  if (!fresh.length) return;
  await addPeople(channelId, fresh);
  const names = await namesOf([me(), ...fresh]);
  const solo = already.size <= 1;
  await systemNote(
    channelId,
    `${names.get(me())} added ${fresh.map((u) => names.get(u)).join(", ")}${solo ? ". With more than one person here, agents answer only when @mentioned." : ""}`,
  );
  for (const userId of fresh) {
    bus.publishTo({ orgId: actor().orgId, userId }, { type: "notify", kind: "mention", title: `${names.get(me())} added you to #${ch.slug}`, body: ch.title, channelId, refId: null });
  }
};
