// Delivers a post to the agents that should read it (spec §2.3), starting runs or folding into busy ones.
import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { EV, type Autonomy, type MessageEventData, type Post } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, tenant } from "../db/scope";
import { eventActor } from "../lib/tenant";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { decideRecipients, type RelevancePick, type RoutingPost } from "../lib/routing";
import { send } from "../inngest/client";
import { defaultAgentRow, dmChannelFor, getAgentRow } from "./agents";
import { getChannelRow, isTeamChannel, joinChannel, memberIds, peopleIn, systemNote } from "./channels";
import { channelConversation, createRun, finishRun, getRunRow, taintRun } from "./runs";
import { modelReady } from "../inngest/models";
import { channelRoster, pickRelevant } from "./router";
import { isNative } from "./files";

export interface StartWork {
  agentId: string;
  channelId: string;
  conversationId?: string;
  text: string;
  postId: string | null;
  from: MessageEventData["from"];
  fromAgentId: string | null;
  tainted: boolean;
  hops: number;
  routineId?: string | null;
  routineAutonomy?: Autonomy | null;
  origin?: string;
  /** Idempotency key for the message event. */
  eventId?: string;
  /** Files sent with the message: refs only, never bytes. */
  files?: MessageEventData["files"];
  /** Asked from another agent's DM or Home: where its answer goes back to. */
  replyTo?: MessageEventData["replyTo"];
}

/**
 * Starts a run for the agent in its conversation, or, if that conversation is already working,
 * sends the message to the same thread so the live run folds it in at its next step (§5.1).
 */
export const startAgentWork = async (w: StartWork): Promise<{ runId: string; queued: boolean }> => {
  const agent = await getAgentRow(w.agentId);
  if (!agent || agent.deleted) throw new Error("Agent not found");
  const conv = w.conversationId
    ? (await db().select().from(schema.conversations).where(inWs(schema.conversations, eq(schema.conversations.id, w.conversationId))))[0]!
    : await channelConversation(w.channelId, w.agentId);

  let runId: string;
  let queued = false;
  const active = conv.busy && conv.activeRunId ? await getRunRow(conv.activeRunId) : null;
  if (active && ["queued", "running", "waiting_approval", "waiting_children"].includes(active.status)) {
    runId = active.id;
    queued = true;
    // Untrusted input joining a run taints the rest of it (§2.7).
    if (w.tainted) await taintRun(runId);
  } else {
    const run = await createRun({
      conversationId: conv.id,
      channelId: w.channelId,
      agentId: w.agentId,
      tainted: w.tainted,
      routineId: w.routineId ?? null,
      routineAutonomy: w.routineAutonomy,
      origin: w.origin ?? w.from,
      wokenByAgentId: w.from === "agent" ? w.fromAgentId : null,
    });
    runId = run.id;
    // No model yet: say so plainly instead of starting a run that can only fail (§14).
    if (!(await modelReady())) {
      await finishRun(runId, "failed", "No model is set up.");
      await systemNote(w.channelId, "No model is set up yet. Add a provider key in Settings › Models.", { runId });
      return { runId, queued: false };
    }
  }

  const data: MessageEventData = {
    actor: eventActor(),
    conversationId: conv.id,
    agentId: w.agentId,
    configVersion: agent.configVersion,
    channelId: w.channelId,
    runId,
    text: w.text,
    postId: w.postId,
    from: w.from,
    fromAgentId: w.fromAgentId,
    tainted: w.tainted,
    hops: w.hops,
    // A delegate or sub-agent conversation keeps the reach it was started with.
    parent: conv.parent ?? null,
    routineId: w.routineId ?? null,
    ...(w.files?.length ? { files: w.files } : {}),
    ...(w.replyTo ? { replyTo: w.replyTo } : {}),
  };
  await send({ name: EV.message, data, id: w.eventId ?? `msg-${w.postId ?? newId("m")}-${w.agentId}` });
  return { runId, queued };
};

/** The message event's file refs, from the post's file attachments. */
const messageFiles = async (post: Post): Promise<NonNullable<MessageEventData["files"]>> => {
  const ids = post.attachments.flatMap((a) => (a.type === "file" ? [a.fileId] : []));
  if (!ids.length) return [];
  // Files sent in a shared channel are readable by the run of whoever sent them (the initiator).
  const rows = await db().select().from(schema.files).where(mine(schema.files, inArray(schema.files.id, ids)));
  return ids.flatMap((id) => {
    const r = rows.find((x) => x.id === id);
    return r ? [{ id: r.id, name: r.name, mime: r.mime, size: r.size, kind: r.kind, pages: r.pages, native: isNative(r) }] : [];
  });
};

const fromOf = (p: Post): RoutingPost["from"] =>
  p.kind === "user" ? "user" : p.kind === "routine" ? "routine" : p.kind === "subagent" ? "subagent" : p.kind === "agent" ? "agent" : "system";

/** The activity line while the relevance check runs: not a real run, so the app shows no agent name. */
export const ROUTING_PHASE_PREFIX = "routing_";
export const ROUTING_PHASE_TEXT = "Choosing who replies…";

/** Routes a new post and wakes who should answer. Returns agent ids queued and runs started. */
export const deliverPost = async (post: Post, opts: { hops?: number } = {}) => {
  const ch = await getChannelRow(post.channelId);
  const home = await defaultAgentRow();
  if (!ch || !home) return { queuedFor: [], startedRuns: [] };
  const members = await memberIds(ch.id);
  const from = fromOf(post);
  // Tagging only people (no @agent, no quote) is a message to them: no agent answers.
  if (from === "user" && (post.mentionUserIds ?? []).length > 0 && post.mentions.length === 0 && !post.quotePostId) {
    return { queuedFor: [], startedRuns: [] };
  }
  // A team channel holds everyone, but its agents are the team's: they still reply when relevant.
  const people = ch.kind === "topic" && !isTeamChannel(ch) ? ((await peopleIn([ch])).get(ch.id) ?? []).length : 1;

  const d = db();
  const [{ n: wakesLastHour } = { n: 0 }] = await d
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.wakeLog)
    .where(inWs(schema.wakeLog, eq(schema.wakeLog.channelId, ch.id), gt(schema.wakeLog.createdAt, new Date(Date.now() - 3600_000))));

  let quotedAgentId: string | null = null;
  if (post.quotePostId) {
    const [q] = await d.select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.id, post.quotePostId)));
    quotedAgentId = q?.authorAgentId ?? null;
  }

  // Relevance: one fast-model call per user message that mentions and quotes nobody, in a topic
  // channel with one person. Agents with "Reply when relevant" off aren't asked about.
  let picks: RelevancePick[] | null = null;
  let quietIds: string[] = [];
  if (from === "user" && ch.kind === "topic" && people <= 1 && post.mentions.length === 0 && !quotedAgentId) {
    const roster = await channelRoster(members);
    quietIds = roster.filter((r) => r.quiet).map((r) => r.id);
    const candidates = roster.filter((r) => !r.quiet);
    const fallback = ch.leadAgentId ?? home.id;
    // Only the lead could answer anyway: skip the call, unless a reply rule might say "don't".
    if (ch.replyRule || !(candidates.length === 1 && candidates[0]!.id === fallback)) {
      // Shown at once in the channel's activity line while the check runs (about a second).
      const line = { type: "run.phase" as const, runId: `${ROUTING_PHASE_PREFIX}${post.id}`, channelId: ch.id, agentId: fallback, detail: ROUTING_PHASE_TEXT, startedAt: new Date().toISOString() };
      bus.publish({ ...line, phase: "waiting_agents" });
      try {
        // The few posts before this one: a message that answers an agent's question goes to that agent.
        const before = await d
          .select({ kind: schema.posts.kind, text: schema.posts.text, authorAgentId: schema.posts.authorAgentId })
          .from(schema.posts)
          .where(inWs(schema.posts, eq(schema.posts.channelId, ch.id), lt(schema.posts.id, post.id), inArray(schema.posts.kind, ["user", "agent"])))
          .orderBy(desc(schema.posts.id))
          .limit(3);
        const slugOf = (id: string | null) => candidates.find((c) => c.id === id)?.slug ?? (id ? "another agent" : "user");
        const recent = before.reverse().map((p) => `${p.kind === "user" ? "user" : slugOf(p.authorAgentId)}: ${p.text.replace(/\s+/g, " ").slice(0, 600)}`);
        picks = await pickRelevant(post.text, candidates, undefined, ch.replyRule, recent);
      } finally {
        bus.publish({ ...line, phase: "idle", detail: null });
      }
    }
  }

  const decision = decideRecipients(
    {
      kind: ch.kind,
      ownerAgentId: ch.kind === "topic" ? null : ch.agentId,
      leadAgentId: ch.leadAgentId,
      defaultAgentId: home.id,
      memberIds: members,
      agentWakes: ch.agentWakes,
      replyMode: ch.letAgentsDecide ? "every" : "one",
      quietIds,
      people,
      hasReplyRule: !!ch.replyRule,
    },
    { from, authorAgentId: post.authorAgentId, mentions: post.mentions, hops: opts.hops ?? 0, quotedAgentId },
    wakesLastHour,
    picks,
  );

  // An agent wakes only for someone who may use it (the run acts for them, §3).
  const allowed: typeof decision.wake = [];
  for (const w of decision.wake) {
    if (await getAgentRow(w.agentId)) allowed.push(w);
    else decision.blocked.push({ agentId: w.agentId, reason: "it isn't shared with you" });
  }
  decision.wake = allowed;
  decision.joins = decision.joins.filter((id) => allowed.some((w) => w.agentId === id));
  for (const id of decision.joins) await joinChannel(ch.id, id);
  for (const b of decision.blocked) {
    const [a] = await d.select({ slug: schema.agents.slug }).from(schema.agents).where(inWs(schema.agents, eq(schema.agents.id, b.agentId)));
    await systemNote(ch.id, `Didn't wake @${a?.slug ?? "agent"}: ${b.reason}.`);
  }
  // Who the relevance call picked, as a quiet line. The lead answering alone needs no note.
  if (decision.routed && !(decision.wake.length === 1 && decision.wake[0]!.agentId === ch.leadAgentId)) {
    const parts = await Promise.all(
      decision.wake.map(async (w) => {
        const why = decision.reasons[w.agentId];
        return `@${(await getAgentRow(w.agentId))?.slug}${why ? ` (${why.replace(/\.$/, "")})` : ""}`;
      }),
    );
    await systemNote(ch.id, `Sent to ${parts.join(", ")}`);
  }
  // Every member replies only when @mentioned: say so once per message rather than go silent.
  if (decision.outsideRule) {
    await systemNote(ch.id, "No reply: outside this channel's reply rule. @mention an agent to ask anyway.");
  } else if (decision.nothingFit) {
    await systemNote(ch.id, "No reply: nothing here for the team. @mention an agent to ask anyway.");
  } else if (from === "user" && ch.kind === "topic" && people <= 1 && decision.wake.length === 0 && post.mentions.length === 0) {
    await systemNote(ch.id, "Nobody here replies unless @mentioned.");
  }

  const author = post.authorAgentId ? await getAgentRow(post.authorAgentId) : null;
  const where = ch.kind === "topic" ? `#${ch.slug}` : ch.kind === "home" ? "Home" : "your DM";
  const queuedFor: string[] = [];
  const startedRuns: string[] = [];
  const files = await messageFiles(post);
  for (const w of decision.wake) {
    // In Home or a DM, an agent other than the channel's owner works in its own DM: its posts and
    // cards land there, and its answer comes back here as a "Message from …" card. Topic channels
    // are shared spaces, so everyone works in them.
    const elsewhere = ch.kind !== "topic" && w.agentId !== ch.agentId ? await getAgentRow(w.agentId) : null;
    const ownerName = ch.agentId ? (await getAgentRow(ch.agentId))?.name ?? "another agent" : "another agent";
    const text = elsewhere
      ? from === "user"
        ? `The user asked you this from their chat with ${ownerName}. Your answer is shown there too:\n\n${post.text}`
        : `@${author?.slug ?? "an agent"} asked you this from its chat with the user. Your answer goes back to it:\n\n${post.text}`
      : from === "user"
        ? post.text
        : `${author ? `@${author.slug}` : post.authorLabel ?? "A routine"} mentioned you in ${where}:\n\n${post.text}`;
    if (from !== "user") {
      await d.insert(schema.wakeLog).values({ ...tenant(), id: newId("wake"), channelId: ch.id, agentId: w.agentId, postId: post.id });
    }
    if (elsewhere) {
      await systemNote(ch.id, `Sent to ${elsewhere.name}. ${elsewhere.name} works in its own chat; its answer will show here.`);
    }
    // An agent that's gone (deleted, or an id that was never this user's) is skipped, so one bad
    // member can't fail the send or starve the agents after it.
    const res = await startAgentWork({
      agentId: w.agentId,
      channelId: elsewhere ? await dmChannelFor(elsewhere) : ch.id,
      ...(elsewhere ? { replyTo: { channelId: ch.id, agentId: from === "user" ? null : post.authorAgentId } } : {}),
      text,
      postId: post.id,
      from: from === "user" ? "user" : "agent",
      fromAgentId: post.authorAgentId,
      tainted: post.tainted,
      hops: w.hops,
      ...(files.length ? { files } : {}),
    }).catch((err: unknown) => {
      if (String((err as Error)?.message) === "Agent not found") return null;
      throw err;
    });
    if (!res) continue;
    if (res.queued) queuedFor.push(w.agentId);
    else startedRuns.push(res.runId);
  }
  return { queuedFor, startedRuns };
};
