import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Channel, Post, PostAttachment, Run } from "@innbot/shared";
import { db, schema } from "../db/client";
import { readMarkers } from "./channelReads";
import { inWs, mine, tenant } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { unreadChannels } from "./agents";
import { toPost, toRun } from "./map";

type ChannelRow = typeof schema.channels.$inferSelect;

export const ACTIVE_RUN = ["queued", "running", "waiting_approval", "waiting_children"];

export const getChannelRow = async (id: string) => {
  const [row] = await db().select().from(schema.channels).where(mine(schema.channels, eq(schema.channels.id, id)));
  return row ?? null;
};

export const memberIds = async (channelId: string) =>
  (await db().select().from(schema.channelMembers).where(inWs(schema.channelMembers, eq(schema.channelMembers.channelId, channelId)))).map((m) => m.agentId);

export const toChannels = async (rows: ChannelRow[]): Promise<Channel[]> => {
  if (rows.length === 0) return [];
  const d = db();
  const ids = rows.map((r) => r.id);
  const members = await d.select().from(schema.channelMembers).where(inWs(schema.channelMembers, inArray(schema.channelMembers.channelId, ids)));
  const [unread, marks] = await Promise.all([unreadChannels(ids), readMarkers(ids)]);
  const working = await d
    .selectDistinct({ channelId: schema.runs.channelId })
    .from(schema.runs)
    .where(inWs(schema.runs, inArray(schema.runs.channelId, ids), inArray(schema.runs.status, ACTIVE_RUN)));
  const waiting = await d
    .select({ channelId: schema.approvals.channelId, n: sql<number>`count(*)::int` })
    .from(schema.approvals)
    .where(inWs(schema.approvals, inArray(schema.approvals.channelId, ids), eq(schema.approvals.status, "pending")))
    .groupBy(schema.approvals.channelId);
  const secretsWaiting = await d
    .select({ channelId: schema.secretRequests.channelId, n: sql<number>`count(*)::int` })
    .from(schema.secretRequests)
    .where(inWs(schema.secretRequests, inArray(schema.secretRequests.channelId, ids), eq(schema.secretRequests.status, "pending")))
    .groupBy(schema.secretRequests.channelId);
  const routines = await d
    .select({ channelId: schema.routines.postToChannelId, n: sql<number>`count(*)::int` })
    .from(schema.routines)
    .where(mine(schema.routines, inArray(schema.routines.postToChannelId, ids), eq(schema.routines.deleted, false)))
    .groupBy(schema.routines.postToChannelId);
  // The current topic's conversation per channel: the owner's (Home, DMs) or the lead's (topics).
  const convs = await d
    .select({
      channelId: schema.conversations.channelId,
      agentId: schema.conversations.agentId,
      used: schema.conversations.contextTokens,
      limit: schema.conversations.contextLimit,
      createdAt: schema.conversations.createdAt,
    })
    .from(schema.conversations)
    .where(inWs(schema.conversations, inArray(schema.conversations.channelId, ids), eq(schema.conversations.kind, "channel")))
    .orderBy(desc(schema.conversations.createdAt));
  const contextOf = (r: ChannelRow) => {
    const agentId = r.kind === "topic" ? r.leadAgentId : r.agentId;
    const c = agentId ? convs.find((x) => x.channelId === r.id && x.agentId === agentId) : undefined;
    return c?.used && c.limit ? { used: c.used, limit: c.limit, agentId: c.agentId } : null;
  };
  return rows.map((r) => {
    const mem = members.filter((m) => m.channelId === r.id).map((m) => m.agentId);
    // Lead first.
    const ordered = r.leadAgentId && mem.includes(r.leadAgentId) ? [r.leadAgentId, ...mem.filter((m) => m !== r.leadAgentId)] : mem;
    return {
      id: r.id,
      kind: r.kind,
      slug: r.slug,
      title: r.title,
      instructions: r.instructions,
      agentId: r.agentId,
      leadAgentId: r.leadAgentId,
      memberAgentIds: ordered,
      agentWakes: r.agentWakes,
      letAgentsDecide: r.letAgentsDecide,
      workingFolder: r.workingFolder,
      archived: r.archived,
      unread: unread.has(r.id),
      lastReadPostId: marks.get(r.id) ?? null,
      working: working.some((w) => w.channelId === r.id),
      waitingCount:
        (waiting.find((w) => w.channelId === r.id)?.n ?? 0) + (secretsWaiting.find((w) => w.channelId === r.id)?.n ?? 0),
      routineCount: routines.find((x) => x.channelId === r.id)?.n ?? 0,
      context: contextOf(r),
      createdAt: r.createdAt.toISOString(),
    };
  });
};

export const getChannel = async (id: string) => {
  const row = await getChannelRow(id);
  return row ? (await toChannels([row]))[0]! : null;
};

export const listChannels = async () => {
  const rows = await db().select().from(schema.channels).where(mine(schema.channels)).orderBy(schema.channels.createdAt);
  // Hide DMs of deleted agents.
  const deleted = new Set(
    (await db().select().from(schema.agents).where(mine(schema.agents, eq(schema.agents.deleted, true)))).map((a) => a.dmChannelId),
  );
  return toChannels(rows.filter((r) => !deleted.has(r.id)));
};

export const publishChannel = async (id: string) => {
  const ch = await getChannel(id);
  if (ch) bus.publish({ type: "channel.updated", channel: ch });
};

// ---------- Posts ----------

export interface NewPost {
  channelId: string;
  kind: Post["kind"];
  text: string;
  conversationId?: string | null;
  sessionId?: string | null;
  authorAgentId?: string | null;
  authorLabel?: string | null;
  mentions?: string[];
  quotePostId?: string | null;
  runId?: string | null;
  tainted?: boolean;
  needsYou?: boolean;
  urgent?: boolean;
  attachments?: PostAttachment[];
  reasoningMs?: number | null;
  reasoning?: string | null;
  clientId?: string | null;
  hops?: number;
}

export const createPost = async (p: NewPost): Promise<Post> => {
  const [row] = await db()
    .insert(schema.posts)
    .values({
      ...tenant(),
      id: newId("post"),
      channelId: p.channelId,
      kind: p.kind,
      text: p.text,
      conversationId: p.conversationId ?? null,
      sessionId: p.sessionId ?? null,
      authorAgentId: p.authorAgentId ?? null,
      authorLabel: p.authorLabel ?? null,
      mentions: p.mentions ?? [],
      quotePostId: p.quotePostId ?? null,
      runId: p.runId ?? null,
      tainted: p.tainted ?? false,
      needsYou: p.needsYou ?? false,
      urgent: p.urgent ?? false,
      attachments: p.attachments ?? [],
      reasoningMs: p.reasoningMs ?? null,
      reasoning: p.reasoning ?? null,
      clientId: p.clientId ?? null,
      hops: p.hops ?? 0,
    })
    .returning();
  const post = toPost(row!);
  bus.publish({ type: "post.created", post });
  return post;
};

export const updatePost = async (id: string, patch: Partial<typeof schema.posts.$inferInsert>) => {
  const [row] = await db().update(schema.posts).set(patch).where(inWs(schema.posts, eq(schema.posts.id, id))).returning();
  if (row) bus.publish({ type: "post.updated", post: toPost(row) });
  return row ? toPost(row) : null;
};

export const systemNote = (channelId: string, text: string, extra: Partial<NewPost> = {}) =>
  createPost({ channelId, kind: "system", text, ...extra });

/** Adds an agent to a channel with a "Name joined" note. No-op if already a member. */
export const joinChannel = async (channelId: string, agentId: string) => {
  const d = db();
  const existing = await d
    .select()
    .from(schema.channelMembers)
    .where(inWs(schema.channelMembers, eq(schema.channelMembers.channelId, channelId), eq(schema.channelMembers.agentId, agentId)));
  if (existing.length > 0) return false;
  await d.insert(schema.channelMembers).values({ ...tenant(), channelId, agentId }).onConflictDoNothing();
  const [agent] = await d.select().from(schema.agents).where(mine(schema.agents, eq(schema.agents.id, agentId)));
  await systemNote(channelId, `${agent?.name ?? "An agent"} joined`);
  await publishChannel(channelId);
  return true;
};

export const timelinePosts = async (channelId: string, before: string | null, limit: number) => {
  const where = before
    ? inWs(schema.posts, eq(schema.posts.channelId, channelId), lt(schema.posts.id, before))
    : inWs(schema.posts, eq(schema.posts.channelId, channelId));
  const rows = await db().select().from(schema.posts).where(where).orderBy(desc(schema.posts.id)).limit(limit + 1);
  const hasMore = rows.length > limit;
  return { posts: rows.slice(0, limit).reverse().map(toPost), hasMore };
};

export const activeRunsIn = async (channelId: string): Promise<Run[]> =>
  (
    await db()
      .select()
      .from(schema.runs)
      .where(inWs(schema.runs, eq(schema.runs.channelId, channelId), inArray(schema.runs.status, ACTIVE_RUN)))
  ).map(toRun);
