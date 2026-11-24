import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Channel, Post, PostAttachment, Run } from "@innbot/shared";
import { db, schema } from "../db/client";
import { readMarkers } from "./channelReads";
import { editable, inWs, isAdmin, mine, seenRoutines, TEAM_OWNER, tenant, usable, visible } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { actor, me, withActor } from "../lib/tenant";
import { unreadChannels } from "./agents";
import { namesOf } from "./people";
import { toPost, toRun } from "./map";

type ChannelRow = typeof schema.channels.$inferSelect;

export const ACTIVE_RUN = ["queued", "running", "waiting_approval", "waiting_children"];

/** A channel the current user can see: their own, or a topic channel they are a person in. */
export const getChannelRow = async (id: string) => {
  const [row] = await db().select().from(schema.channels).where(visible(schema.channels, eq(schema.channels.id, id)));
  return row ?? null;
};

/** A channel the current user may change: one they created, or a team channel for an admin. */
export const getOwnChannelRow = async (id: string) => {
  const [row] = await db().select().from(schema.channels).where(editable(schema.channels, eq(schema.channels.id, id)));
  return row ?? null;
};

/** The workspace's team channel (#marketing): everyone in the workspace is in it. */
export const isTeamChannel = (row: Pick<ChannelRow, "ownerUserId">) => row.ownerUserId === TEAM_OWNER;
export const canEditChannel = (row: Pick<ChannelRow, "ownerUserId">) => row.ownerUserId === me() || (isTeamChannel(row) && isAdmin());

// ---------- People in channels (accounts phase 2) ----------

/** Everyone still in the current workspace, earliest first. A local install has just its owner. */
export const workspaceMemberIds = async (): Promise<string[]> => {
  const m = schema.memberships;
  const rows = await db().select({ userId: m.userId }).from(m).where(and(eq(m.workspaceId, actor().orgId), isNull(m.leftAt))).orderBy(m.createdAt);
  const ids = rows.map((r) => r.userId);
  return ids.length ? ids : [me()];
};

/** The people in each channel: its creator first, then whoever was invited. A team channel holds everyone. */
export const peopleIn = async (rows: Pick<ChannelRow, "id" | "ownerUserId" | "kind">[]): Promise<Map<string, string[]>> => {
  const topics = rows.filter((r) => r.kind === "topic").map((r) => r.id);
  const extra = topics.length
    ? await db().select().from(schema.channelPeople).where(inWs(schema.channelPeople, inArray(schema.channelPeople.channelId, topics))).orderBy(schema.channelPeople.joinedAt)
    : [];
  const everyone = rows.some(isTeamChannel) ? await workspaceMemberIds() : [];
  return new Map(rows.map((r) => [r.id, isTeamChannel(r) ? everyone : [...new Set([r.ownerUserId, ...extra.filter((p) => p.channelId === r.id).map((p) => p.userId)])]]));
};

const AUDIENCE_MS = 5_000;
const audienceCache = new Map<string, { at: number; ids: string[] }>();
export const forgetAudience = (channelId: string) => audienceCache.delete(channelId);

/** Everyone who hears live events about a channel: its people (just the owner for Home and DMs). */
export const channelAudience = async (channelId: string) => {
  const orgId = actor().orgId;
  const key = channelId;
  const hit = audienceCache.get(key);
  let ids = hit && Date.now() - hit.at < AUDIENCE_MS ? hit.ids : null;
  if (!ids) {
    const [row] = await db().select().from(schema.channels).where(inWs(schema.channels, eq(schema.channels.id, channelId)));
    ids = row ? (await peopleIn([row])).get(row.id)! : [];
    audienceCache.set(key, { at: Date.now(), ids });
  }
  return ids.map((userId) => ({ orgId, userId }));
};
bus.setAudience(channelAudience);

export const addPeople = async (channelId: string, userIds: string[]) => {
  if (!userIds.length) return;
  await db()
    .insert(schema.channelPeople)
    .values(userIds.map((userId) => ({ ...tenant(), channelId, userId, role: "member" as const, invitedByUserId: me() })))
    .onConflictDoNothing();
  audienceCache.delete(channelId);
};

export const removePerson = async (channelId: string, userId: string) => {
  await db().delete(schema.channelPeople).where(inWs(schema.channelPeople, eq(schema.channelPeople.channelId, channelId), eq(schema.channelPeople.userId, userId)));
  audienceCache.delete(channelId);
};

export const memberIds = async (channelId: string) =>
  (await db().select().from(schema.channelMembers).where(inWs(schema.channelMembers, eq(schema.channelMembers.channelId, channelId)))).map((m) => m.agentId);

export const toChannels = async (rows: ChannelRow[]): Promise<Channel[]> => {
  if (rows.length === 0) return [];
  const d = db();
  const ids = rows.map((r) => r.id);
  const members = await d.select().from(schema.channelMembers).where(inWs(schema.channelMembers, inArray(schema.channelMembers.channelId, ids)));
  const [unread, marks, people] = await Promise.all([unreadChannels(ids), readMarkers(ids), peopleIn(rows)]);
  // Member agents I can't use myself (another person's) still need a name and avatar on screen.
  const memberAgentIds = [...new Set(members.map((m) => m.agentId))];
  const usableIds = new Set(
    memberAgentIds.length ? (await d.select({ id: schema.agents.id }).from(schema.agents).where(usable(schema.agents, inArray(schema.agents.id, memberAgentIds)))).map((a) => a.id) : [],
  );
  const others = memberAgentIds.filter((id) => !usableIds.has(id));
  const directory = others.length
    ? await d
        .select({ id: schema.agents.id, slug: schema.agents.slug, name: schema.agents.name, avatar: schema.agents.avatar, ownerUserId: schema.agents.ownerUserId })
        .from(schema.agents)
        .where(inWs(schema.agents, inArray(schema.agents.id, others)))
    : [];
  // Whose they are, so two people's Chiefs read as "Alice's" and "Bob's".
  const ownerNames = await namesOf(directory.map((a) => a.ownerUserId).filter((u) => u !== TEAM_OWNER));
  const working = await d
    .selectDistinct({ channelId: schema.runs.channelId })
    .from(schema.runs)
    .where(inWs(schema.runs, inArray(schema.runs.channelId, ids), inArray(schema.runs.status, ACTIVE_RUN)));
  const waiting = await d
    .select({ channelId: schema.approvals.channelId, n: sql<number>`count(*)::int` })
    .from(schema.approvals)
    .where(inWs(schema.approvals, inArray(schema.approvals.channelId, ids), eq(schema.approvals.status, "pending"), eq(schema.approvals.initiatorUserId, me())))
    .groupBy(schema.approvals.channelId);
  const secretsWaiting = await d
    .select({ channelId: schema.secretRequests.channelId, n: sql<number>`count(*)::int` })
    .from(schema.secretRequests)
    .where(inWs(schema.secretRequests, inArray(schema.secretRequests.channelId, ids), eq(schema.secretRequests.status, "pending"), eq(schema.secretRequests.initiatorUserId, me())))
    .groupBy(schema.secretRequests.channelId);
  const routines = await d
    .select({ channelId: schema.routines.postToChannelId, n: sql<number>`count(*)::int` })
    .from(schema.routines)
    .where(seenRoutines(schema.routines, inArray(schema.routines.postToChannelId, ids), eq(schema.routines.deleted, false)))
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
      memberUserIds: people.get(r.id) ?? [r.ownerUserId],
      ownerUserId: r.ownerUserId,
      team: isTeamChannel(r),
      canEdit: canEditChannel(r),
      ...(r.kind === "topic" ? { agentDirectory: directory.filter((a) => ordered.includes(a.id)).map(({ ownerUserId, ...a }) => ({ ...a, ownerName: ownerNames.get(ownerUserId) ?? null })) } : {}),
      agentWakes: r.agentWakes,
      letAgentsDecide: r.letAgentsDecide,
      replyMode: r.letAgentsDecide ? ("every" as const) : ("one" as const),
      replyRule: r.replyRule ?? null,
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
  const rows = await db().select().from(schema.channels).where(visible(schema.channels)).orderBy(schema.channels.createdAt);
  // Hide DMs of agents that are deleted, or that are no longer shared with me.
  const live = new Set(
    (await db().select({ id: schema.agents.id }).from(schema.agents).where(usable(schema.agents, eq(schema.agents.deleted, false)))).map((a) => a.id),
  );
  return toChannels(rows.filter((r) => r.kind === "topic" || (r.agentId && live.has(r.agentId))));
};

/**
 * Tells everyone in a channel it changed. Unread, read markers and waiting counts are per person, so
 * each person's copy is worked out as them.
 */
export const publishChannel = async (id: string) => {
  const ch = await getChannel(id);
  if (!ch) return;
  bus.publish({ type: "channel.updated", channel: ch });
  const a = actor();
  for (const userId of ch.memberUserIds ?? []) {
    if (userId === a.userId) continue;
    const who = { ...a, userId, role: "member" as const };
    const theirs = await withActor(who, () => getChannel(id));
    if (theirs) bus.publishTo(who, { type: "channel.updated", channel: theirs });
  }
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
  /** The person who wrote it (defaults to the current user for user posts). */
  authorUserId?: string | null;
  mentionUserIds?: string[];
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
      authorUserId: p.authorUserId ?? (p.kind === "user" ? me() : null),
      mentions: p.mentions ?? [],
      mentionUserIds: p.mentionUserIds ?? [],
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

/** "Scout", "Scout and Researcher", "Scout, Researcher and Analyst". */
const nameList = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Adds agents to a channel with one "X and Y joined" note. Ones already in are skipped. Returns how many joined. */
export const joinChannels = async (channelId: string, agentIds: string[]) => {
  const d = db();
  const M = schema.channelMembers;
  const ids = [...new Set(agentIds)];
  if (!ids.length) return 0;
  const added = await d
    .insert(M)
    .values(ids.map((agentId) => ({ ...tenant(), channelId, agentId })))
    .onConflictDoNothing()
    .returning({ agentId: M.agentId });
  if (!added.length) return 0;
  const rows = await d.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(inWs(schema.agents, inArray(schema.agents.id, added.map((a) => a.agentId))));
  await systemNote(channelId, `${nameList(ids.filter((id) => added.some((a) => a.agentId === id)).map((id) => rows.find((r) => r.id === id)?.name ?? "An agent"))} joined`);
  await publishChannel(channelId);
  return added.length;
};

/** Adds one agent to a channel with a "Name joined" note. No-op if already a member. */
export const joinChannel = async (channelId: string, agentId: string) => (await joinChannels(channelId, [agentId])) > 0;

/** Takes agents out of a channel, with one "X and Y left" note. Returns how many left. */
export const leaveChannel = async (channelId: string, agentIds: string[]) => {
  const d = db();
  const M = schema.channelMembers;
  const gone = await d.delete(M).where(inWs(M, eq(M.channelId, channelId), inArray(M.agentId, agentIds))).returning({ agentId: M.agentId });
  if (!gone.length) return 0;
  const names = (await d.select({ name: schema.agents.name }).from(schema.agents).where(inWs(schema.agents, inArray(schema.agents.id, gone.map((g) => g.agentId))))).map((a) => a.name);
  await systemNote(channelId, `${nameList(names)} left`);
  await publishChannel(channelId);
  return gone.length;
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
