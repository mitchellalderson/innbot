// Self-healing routines. The host counts failed runs and empty reports in a row. At 2 failures or 3
// empty reports it opens a fix row (at most one per routine per 7 days) and wakes the routine's agent
// in its DM to diagnose with inspect_work. The agent proposes one specific fix with
// propose_routine_fix, which posts a card; the user applies it with one click or dismisses it.
// Nothing about the routine changes until they do. Off with Settings.selfHealing = false.
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import type { RoutineFix, Trigger } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, owned } from "../db/scope";
import { newId, truncate } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { scheduleText } from "../lib/schedule";
import { configAt, dmChannelFor, getOwnAgentRow, updateAgentConfig } from "./agents";
import { startAgentWork } from "./dispatch";
import { publishRoutine } from "./routines";
import { getSettings } from "./settings";

export const HEAL_AFTER_FAILS = 2;
export const HEAL_AFTER_EMPTIES = 3;
export const HEAL_COOLDOWN_MS = 7 * 24 * 3600_000;
/** A report shorter than this (ignoring spaces) counts as near-empty. */
const NEAR_EMPTY_CHARS = 40;

export type RoutineOutcome = "ok" | "failed" | "empty" | "quiet";

/** "quiet" is a deliberate NOTHING_TO_REPORT: healthy, so it resets both counts. */
export const classifyOutcome = (o: { text: string; failed: string | null; nothingToReport?: boolean }): RoutineOutcome => {
  if (o.failed) return "failed";
  if (o.nothingToReport) return "quiet";
  return o.text.replace(/\s+/g, "").length < NEAR_EMPTY_CHARS ? "empty" : "ok";
};

type RoutineRow = typeof schema.routines.$inferSelect;
type FixRow = typeof schema.routineFixes.$inferSelect;

/** Updates the routine's streaks; at a threshold, starts a diagnosis. Returns the fix id if one started. */
export const recordRoutineOutcome = async (routineId: string, outcome: RoutineOutcome, now = new Date()): Promise<string | null> => {
  const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, routineId)));
  if (!r) return null;
  const failStreak = outcome === "failed" ? r.failStreak + 1 : 0;
  const emptyStreak = outcome === "empty" ? r.emptyStreak + 1 : outcome === "failed" ? r.emptyStreak : 0;
  const [row] = await db().update(schema.routines).set({ failStreak, emptyStreak }).where(mine(schema.routines, eq(schema.routines.id, routineId))).returning();
  if (!row) return null;
  if (failStreak >= HEAL_AFTER_FAILS) return startDiagnosis(row, "failing", now);
  if (emptyStreak >= HEAL_AFTER_EMPTIES) return startDiagnosis(row, "empty", now);
  return null;
};

/** Opens a fix row and wakes the agent, unless switched off or one was made in the last 7 days. */
export const startDiagnosis = async (r: RoutineRow, reason: "failing" | "empty", now = new Date()): Promise<string | null> => {
  const settings = await getSettings();
  if (settings.selfHealing === false) return null;
  const [recent] = await db()
    .select({ id: schema.routineFixes.id })
    .from(schema.routineFixes)
    .where(mine(schema.routineFixes, eq(schema.routineFixes.routineId, r.id), gt(schema.routineFixes.createdAt, new Date(now.getTime() - HEAL_COOLDOWN_MS))));
  if (recent) return null;
  const agent = await getOwnAgentRow(r.agentId);
  if (!agent || agent.archived || agent.deleted) return null;
  const id = newId("fix");
  await db().insert(schema.routineFixes).values({ ...owned(), id, routineId: r.id, agentId: r.agentId, reason, createdAt: now });
  const runs = await db()
    .select({ id: schema.runs.id, status: schema.runs.status, error: schema.runs.error })
    .from(schema.runs)
    .where(inWs(schema.runs, eq(schema.runs.routineId, r.id)))
    .orderBy(desc(schema.runs.startedAt))
    .limit(3);
  const lastError = runs.find((x) => x.error)?.error;
  const what = reason === "failing" ? `has failed its last ${r.failStreak} runs` : `has come back empty or nearly empty its last ${r.emptyStreak} runs`;
  const text = [
    `Routine "${r.name}" ${what}.${lastError ? ` Last error: ${truncate(lastError, 300)}` : ""}`,
    `Recent runs: ${runs.map((x) => x.id).join(", ") || "none recorded"}.`,
    `Its prompt: ${truncate(r.prompt, 600)}`,
    "Diagnose it: look at those runs with inspect_work, then call propose_routine_fix once with one specific fix (an edited prompt, a new schedule, or a connector to add) and a one-line reason. Don't change the routine yourself; the user applies the fix. If you can't find a fix, say so in one short message.",
  ].join("\n\n");
  await startAgentWork({
    agentId: r.agentId,
    channelId: await dmChannelFor(agent),
    text,
    postId: null,
    from: "system",
    fromAgentId: null,
    tainted: false,
    hops: 0,
    origin: "heal",
    eventId: `heal-${id}`,
  });
  return id;
};

/** The open diagnosis for a routine, if the host started one and no fix is proposed yet. */
export const openDiagnosis = async (routineId: string) =>
  (await db().select().from(schema.routineFixes).where(mine(schema.routineFixes, eq(schema.routineFixes.routineId, routineId), eq(schema.routineFixes.status, "diagnosing"))))[0] ?? null;

export const proposeFix = async (fixId: string, p: { diagnosis: string; prompt?: string; trigger?: Trigger; addConnectors?: string[] }, postId: string | null) => {
  const [row] = await db()
    .update(schema.routineFixes)
    .set({
      status: "proposed",
      diagnosis: p.diagnosis,
      changes: { ...(p.prompt ? { prompt: p.prompt } : {}), ...(p.trigger ? { trigger: p.trigger } : {}), ...(p.addConnectors?.length ? { addConnectors: p.addConnectors } : {}) },
      postId,
    })
    .where(mine(schema.routineFixes, eq(schema.routineFixes.id, fixId), eq(schema.routineFixes.status, "diagnosing")))
    .returning();
  return row ?? null;
};

export const toRoutineFix = async (f: FixRow): Promise<RoutineFix> => {
  const [r] = await db().select({ name: schema.routines.name }).from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, f.routineId)));
  const pkgs = f.changes.addConnectors?.length
    ? await db().select({ id: schema.connectorPackages.id, name: schema.connectorPackages.name }).from(schema.connectorPackages).where(inWs(schema.connectorPackages, inArray(schema.connectorPackages.id, f.changes.addConnectors)))
    : [];
  return {
    id: f.id,
    routineId: f.routineId,
    routineName: r?.name ?? "Routine",
    agentId: f.agentId,
    reason: f.reason,
    diagnosis: f.diagnosis,
    changes: {
      ...(f.changes.prompt ? { prompt: f.changes.prompt } : {}),
      ...(f.changes.trigger ? { trigger: f.changes.trigger, scheduleText: scheduleText(f.changes.trigger) } : {}),
      ...(f.changes.addConnectors?.length
        ? { addConnectors: f.changes.addConnectors.map((id) => ({ id, title: pkgs.find((p) => p.id === id)?.name ?? id })) }
        : {}),
    },
    status: f.status,
    createdAt: f.createdAt.toISOString(),
    decidedAt: f.decidedAt?.toISOString() ?? null,
  };
};

export const getFixRow = async (id: string) => (await db().select().from(schema.routineFixes).where(mine(schema.routineFixes, eq(schema.routineFixes.id, id))))[0] ?? null;

/** The user's one click: applies exactly what the card showed, through the routine and agent services. */
export const applyFix = async (id: string): Promise<FixRow | null> => {
  const f = await getFixRow(id);
  if (!f || f.status !== "proposed") return f;
  const c = f.changes;
  if (c.prompt || c.trigger) {
    // The same route the routine editor uses (validation, schedule text, watch reset). Lazy: the API imports this file.
    const { internalApi } = await import("../lib/internalApi");
    await internalApi("PATCH", `/routines/${f.routineId}`, { ...(c.prompt ? { prompt: c.prompt } : {}), ...(c.trigger ? { trigger: c.trigger } : {}) });
  }
  if (c.addConnectors?.length) {
    const agent = await getOwnAgentRow(f.agentId);
    const config = agent ? await configAt(agent.id, agent.configVersion) : null;
    if (agent && config) {
      const packages = [...new Set([...config.toolScope.packages, ...c.addConnectors])];
      await updateAgentConfig(agent.id, { toolScope: { ...config.toolScope, packages } });
    }
  }
  const [routine] = await db().update(schema.routines).set({ failStreak: 0, emptyStreak: 0 }).where(mine(schema.routines, eq(schema.routines.id, f.routineId))).returning();
  if (routine) publishRoutine(routine);
  const [row] = await db()
    .update(schema.routineFixes)
    .set({ status: "applied", decidedAt: new Date() })
    .where(mine(schema.routineFixes, and(eq(schema.routineFixes.id, id), eq(schema.routineFixes.status, "proposed"))))
    .returning();
  await appendLedger({ kind: "routine", summary: `Applied a fix to ${routine?.name ?? "a routine"}: ${truncate(f.diagnosis, 120)}`, actor: "user", ref: { type: "routine", id: f.routineId } });
  return row ?? f;
};

export const dismissFix = async (id: string): Promise<FixRow | null> => {
  const [row] = await db()
    .update(schema.routineFixes)
    .set({ status: "dismissed", decidedAt: new Date() })
    .where(mine(schema.routineFixes, eq(schema.routineFixes.id, id), eq(schema.routineFixes.status, "proposed")))
    .returning();
  return row ?? (await getFixRow(id));
};
