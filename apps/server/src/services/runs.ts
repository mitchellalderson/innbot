import { and, desc, eq, inArray, isNull, like, or, sql } from "drizzle-orm";
import type { Autonomy, MessageEventData, RunPhase } from "@innbot/shared";
import { minAutonomy } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, tenant } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { me } from "../lib/tenant";
import { configAt, getAgentRow, publishAgent } from "./agents";
import { ACTIVE_RUN, publishChannel, updatePost } from "./channels";
import { toApproval, toRun, toSecretRequest, toToolCall } from "./map";
import { getSettings } from "./settings";

type ConvKind = (typeof schema.conversations.$inferSelect)["kind"];

export const getConversation = async (id: string) => {
  const [row] = await db().select().from(schema.conversations).where(inWs(schema.conversations, eq(schema.conversations.id, id)));
  return row ?? null;
};

/** One private conversation per agent per channel (§2.2). */
export const channelConversation = async (channelId: string, agentId: string) => {
  const d = db();
  const [row] = await d
    .select()
    .from(schema.conversations)
    .where(
      inWs(
        schema.conversations,
        eq(schema.conversations.channelId, channelId),
        eq(schema.conversations.agentId, agentId),
        eq(schema.conversations.kind, "channel"),
        isNull(schema.conversations.parentRunId),
      ),
    )
    .orderBy(desc(schema.conversations.createdAt))
    .limit(1);
  if (row) return row;
  return createConversation({ channelId, agentId, kind: "channel" });
};

export const createConversation = async (c: {
  channelId: string;
  agentId: string;
  kind: ConvKind;
  parentRunId?: string | null;
  label?: string | null;
  parent?: MessageEventData["parent"];
}) => {
  const id = newId("conv");
  const sessionId = newId("ses");
  const d = db();
  await d.insert(schema.sessions).values({ ...tenant(), id: sessionId, conversationId: id, reason: "start" });
  const [row] = await d
    .insert(schema.conversations)
    .values({ ...tenant(), id, channelId: c.channelId, agentId: c.agentId, kind: c.kind, parentRunId: c.parentRunId ?? null, label: c.label ?? null, parent: c.parent ?? null, currentSessionId: sessionId })
    .returning();
  return row!;
};

export const getRunRow = async (id: string) => {
  const [row] = await db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, id)));
  return row ?? null;
};

/** The autonomy in force: the lowest of global, the agent's ceiling and the routine's level (§3.4). */
export const autonomyFor = async (agentId: string, version: number, routineLevel: Autonomy | null, parentCeiling: Autonomy | null) => {
  const settings = await getSettings();
  const cfg = await configAt(agentId, version);
  return minAutonomy(settings.globalAutonomy, cfg?.autonomyCeiling, routineLevel, parentCeiling);
};

export const createRun = async (r: {
  conversationId: string;
  channelId: string;
  agentId: string;
  parentRunId?: string | null;
  routineId?: string | null;
  tainted?: boolean;
  depth?: number;
  origin?: string;
  wokenByAgentId?: string | null;
  routineAutonomy?: Autonomy | null;
  parentCeiling?: Autonomy | null;
}) => {
  const agent = await getAgentRow(r.agentId);
  if (!agent) throw new Error("Agent not found");
  const d0 = db();
  // A later run in the same conversation keeps what the first was started with: a child's reach
  // (its parent's ceiling), a routine's autonomy, and taint, since the thread's history still holds
  // whatever untrusted text an earlier run read (§2.5, §2.7, §3.4). New topic starts a fresh conversation.
  const conv = await getConversation(r.conversationId);
  const parentCeiling = conv?.parent ? minAutonomy(r.parentCeiling ?? null, conv.parent.autonomyCeiling as Autonomy) : r.parentCeiling ?? null;
  let routineAutonomy = r.routineAutonomy ?? null;
  if (r.routineId && r.routineAutonomy === undefined) {
    const [rt] = await d0.select({ autonomy: schema.routines.autonomy }).from(schema.routines).where(inWs(schema.routines, eq(schema.routines.id, r.routineId)));
    routineAutonomy = rt?.autonomy ?? null;
  }
  const [taintedBefore] = r.tainted
    ? [true]
    : await d0.select({ id: schema.runs.id }).from(schema.runs).where(inWs(schema.runs, eq(schema.runs.conversationId, r.conversationId), eq(schema.runs.tainted, true))).limit(1);
  const autonomy = await autonomyFor(r.agentId, agent.configVersion, routineAutonomy, parentCeiling);
  const [row] = await db()
    .insert(schema.runs)
    .values({
      ...tenant(),
      initiatorUserId: me(),
      id: newId("run"),
      conversationId: r.conversationId,
      channelId: r.channelId,
      agentId: r.agentId,
      configVersion: agent.configVersion,
      parentRunId: r.parentRunId ?? conv?.parentRunId ?? null,
      routineId: r.routineId ?? null,
      autonomy,
      tainted: !!taintedBefore,
      depth: r.depth ?? (conv?.parent ? 1 : 0),
      origin: r.origin ?? "user",
      wokenByAgentId: r.wokenByAgentId ?? null,
      status: "queued",
      phase: "thinking",
    })
    .returning();
  await db().update(schema.conversations).set({ busy: true, activeRunId: row!.id }).where(inWs(schema.conversations, eq(schema.conversations.id, r.conversationId)));
  bus.publish({ type: "run.updated", run: toRun(row!), channelId: r.channelId });
  bus.publish({ type: "run.phase", runId: row!.id, channelId: r.channelId, agentId: r.agentId, phase: "thinking", detail: null, startedAt: new Date().toISOString() });
  void publishAgent(r.agentId);
  void publishChannel(r.channelId);
  return row!;
};

const TERMINAL = ["completed", "failed", "stopped", "interrupted"];

export const updateRun = async (id: string, patch: Partial<typeof schema.runs.$inferInsert>) => {
  // A finished run stays finished: a later phase or turn update (from a run that hasn't noticed it
  // was stopped yet) must never flip it back to running.
  if (patch.status && !TERMINAL.includes(patch.status)) {
    const [cur] = await db().select({ status: schema.runs.status }).from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, id)));
    if (cur && TERMINAL.includes(cur.status)) {
      const { status: _ignored, phase: _p, phaseDetail: _d, ...rest } = patch;
      if (!Object.keys(rest).length) return null;
      patch = rest;
    }
  }
  const [row] = await db().update(schema.runs).set(patch).where(inWs(schema.runs, eq(schema.runs.id, id))).returning();
  if (!row) return null;
  bus.publish({ type: "run.updated", run: toRun(row), channelId: row.channelId });
  return row;
};

export const setPhase = async (runId: string, phase: RunPhase, detail: string | null = null) => {
  const row = await updateRun(runId, { phase, phaseDetail: detail, ...(phase !== "idle" ? { status: "running" } : {}) });
  if (row) {
    bus.publish({ type: "run.phase", runId, channelId: row.channelId, agentId: row.agentId, phase, detail, startedAt: new Date().toISOString() });
  }
};

/** Ends a run, frees its conversation, and refreshes fleet/channel state. */
const OPEN_STEP_NOTE: Record<"completed" | "failed" | "stopped" | "interrupted", string> = {
  completed: "Ended with the run.",
  failed: "The run failed before this step finished.",
  stopped: "Stopped before it finished.",
  interrupted: "Interrupted before it finished.",
};

/**
 * Steps still marked running when their run ends never finished: a stop cancels the Inngest run, so
 * the step's own "done" record never happens. Mark them interrupted so no timer keeps counting.
 */
const closeOpenToolCalls = async (runId: string, channelId: string, status: keyof typeof OPEN_STEP_NOTE) => {
  const rows = await db()
    .update(schema.toolCalls)
    .set({ status: "interrupted", output: OPEN_STEP_NOTE[status], endedAt: new Date() })
    .where(inWs(schema.toolCalls, eq(schema.toolCalls.runId, runId), eq(schema.toolCalls.status, "running")))
    .returning();
  for (const r of rows) bus.publish({ type: "toolcall.updated", call: toToolCall(r), channelId, workCardId: r.workCardId });
};

/** At startup: steps left running by runs that already ended (from before this fix, or a crash). */
export const closeOrphanedToolCalls = async (): Promise<number> => {
  const rows = await db()
    .update(schema.toolCalls)
    .set({ status: "interrupted", output: "Interrupted before it finished.", endedAt: new Date() })
    .where(
      and(
        eq(schema.toolCalls.status, "running"),
        sql`not exists (select 1 from ${schema.runs} r where r.id = ${schema.toolCalls.runId} and r.status in (${sql.join(ACTIVE_RUN.map((x) => sql`${x}`), sql`, `)}))`,
      ),
    )
    .returning({ id: schema.toolCalls.id });
  return rows.length;
};

export const finishRun = async (runId: string, status: "completed" | "failed" | "stopped" | "interrupted", error: string | null = null) => {
  const row = await getRunRow(runId);
  if (!row) return null;
  if (!ACTIVE_RUN.includes(row.status)) return row; // already ended (e.g. stopped by the user)
  const updated = await updateRun(runId, { status, phase: "idle", phaseDetail: null, endedAt: new Date(), error });
  const d = db();
  await closeOpenToolCalls(runId, row.channelId, status);
  if (status !== "completed") await closeOpenAsks(row);
  const conv = await getConversation(row.conversationId);
  if (conv?.activeRunId === runId) {
    // Another queued run in the same conversation keeps it busy.
    const others = await d
      .select()
      .from(schema.runs)
      .where(inWs(schema.runs, eq(schema.runs.conversationId, row.conversationId), inArray(schema.runs.status, ACTIVE_RUN)))
      .orderBy(desc(schema.runs.startedAt));
    await d
      .update(schema.conversations)
      .set({ busy: others.length > 0, activeRunId: others[0]?.id ?? null })
      .where(inWs(schema.conversations, eq(schema.conversations.id, row.conversationId)));
  }
  bus.publish({ type: "run.phase", runId, channelId: row.channelId, agentId: row.agentId, phase: "idle", detail: null, startedAt: new Date().toISOString() });
  void publishAgent(row.agentId);
  void publishChannel(row.channelId);
  return updated;
};

/** Marks the run tainted (§2.7). Taint is for the rest of the run. */
export const taintRun = async (runId: string) => {
  const row = await getRunRow(runId);
  if (row && !row.tainted) await updateRun(runId, { tainted: true });
};

/**
 * Cancels the Inngest run behind one of our runs (DELETE /v1/runs/{id} through the SDK's API
 * client), so Stop ends the work itself, not just our record of it. A run that's already gone
 * (404) is fine.
 */
export const cancelInngestRun = async (inngestRunId: string | null | undefined): Promise<boolean> => {
  if (!inngestRunId) return false;
  const { inngest } = await import("../inngest/client");
  const api = (inngest as unknown as { inngestApi?: { cancelRun: (id: string) => Promise<{ ok: boolean; error?: { status: number; error: string } }> } }).inngestApi;
  if (!api) return false;
  const res = await api.cancelRun(inngestRunId).catch((e: Error) => ({ ok: false, error: { status: 0, error: e.message } }));
  if (!res.ok && res.error?.status !== 404) console.warn(`[stop] couldn't cancel Inngest run ${inngestRunId}: ${res.error?.error}`);
  return res.ok;
};

/**
 * A run that stopped, failed or was lost leaves nothing waiting on the user: its pending approvals
 * expire, its secret requests close, and their "needs you" posts clear. A child's approvals are kept
 * on its parent's run (they wait where the top-level work is), so they're matched by label too.
 */
const closeOpenAsks = async (run: typeof schema.runs.$inferSelect) => {
  const d = db();
  const conv = run.parentRunId ? await getConversation(run.conversationId) : null;
  const childMatch = run.parentRunId && conv?.label ? and(eq(schema.approvals.runId, run.parentRunId), like(schema.approvals.askingLabel, `%/${conv.label}`)) : undefined;
  const approvals = await d
    .update(schema.approvals)
    .set({ status: "expired" })
    .where(inWs(schema.approvals, eq(schema.approvals.status, "pending"), childMatch ? or(eq(schema.approvals.runId, run.id), childMatch) : eq(schema.approvals.runId, run.id)))
    .returning();
  for (const a of approvals) {
    for (const id of [a.postId, a.homePointerPostId]) if (id) await updatePost(id, { needsYou: false });
    bus.publish({ type: "approval.updated", approval: toApproval(a) });
  }
  const requests = await d
    .update(schema.secretRequests)
    .set({ status: "timed_out" })
    .where(inWs(schema.secretRequests, eq(schema.secretRequests.runId, run.id), eq(schema.secretRequests.status, "pending")))
    .returning();
  for (const r of requests) bus.publish({ type: "secret_request.updated", request: toSecretRequest(r) });
  const posts = await d.select({ id: schema.posts.id }).from(schema.posts).where(inWs(schema.posts, eq(schema.posts.runId, run.id), eq(schema.posts.needsYou, true)));
  for (const p of posts) await updatePost(p.id, { needsYou: false });
};
