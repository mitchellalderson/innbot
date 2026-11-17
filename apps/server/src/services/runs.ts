import { desc, eq, inArray, isNull } from "drizzle-orm";
import type { Autonomy, MessageEventData, RunPhase } from "@innbot/shared";
import { minAutonomy } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, tenant } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { me } from "../lib/tenant";
import { configAt, getAgentRow, publishAgent } from "./agents";
import { ACTIVE_RUN, publishChannel } from "./channels";
import { toRun } from "./map";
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
  const autonomy = await autonomyFor(r.agentId, agent.configVersion, r.routineAutonomy ?? null, r.parentCeiling ?? null);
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
      parentRunId: r.parentRunId ?? null,
      routineId: r.routineId ?? null,
      autonomy,
      tainted: r.tainted ?? false,
      depth: r.depth ?? 0,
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
export const finishRun = async (runId: string, status: "completed" | "failed" | "stopped" | "interrupted", error: string | null = null) => {
  const row = await getRunRow(runId);
  if (!row) return null;
  if (!ACTIVE_RUN.includes(row.status)) return row; // already ended (e.g. stopped by the user)
  const updated = await updateRun(runId, { status, phase: "idle", phaseDetail: null, endedAt: new Date(), error });
  const d = db();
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
