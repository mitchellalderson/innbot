import { eq } from "drizzle-orm";
import type { Autonomy, Initiative, Routine, Trigger, WatchEvent } from "@innbot/shared";
import { db, schema } from "../db/client";
import { mine, owned } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { nextRuns } from "../lib/schedule";
import { getChannelRow, joinChannel, publishChannel } from "./channels";
import { toRoutine } from "./map";
import { createConversation } from "./runs";
import { eventsMessage, triggerTextFor } from "./watches";
import { startAgentWork } from "./dispatch";
import { countRoutineRun } from "./routineDelivery";

export const getRoutineRow = async (id: string) => {
  const [row] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, id)));
  return row && !row.deleted ? row : null;
};

export const publishRoutine = (row: typeof schema.routines.$inferSelect) => bus.publish({ type: "routine.updated", routine: toRoutine(row) });

export const createRoutineRow = async (r: {
  agentId: string;
  createdByAgentId?: string | null;
  name: string;
  prompt: string;
  trigger: Trigger;
  postToChannelId: string;
  alsoSendTo?: string[];
  initiative?: Initiative;
  quietHours?: { start: string; end: string } | null;
  urgent?: boolean;
  gate?: string | null;
  caps?: Routine["caps"];
  autonomy?: Autonomy | null;
  paused?: boolean;
  webhookSecretHash?: string | null;
}): Promise<Routine> => {
  const ch = await getChannelRow(r.postToChannelId);
  if (!ch) throw new Error("Channel not found");
  // Each routine has its own private conversation (§4.1).
  const conv = await createConversation({ channelId: ch.id, agentId: r.agentId, kind: "routine", label: r.name });
  const id = newId("rtn");
  const [row] = await db()
    .insert(schema.routines)
    .values({
      ...owned(),
      id,
      agentId: r.agentId,
      createdByAgentId: r.createdByAgentId ?? null,
      name: r.name,
      prompt: r.prompt,
      trigger: r.trigger,
      postToChannelId: ch.id,
      alsoSendTo: r.alsoSendTo ?? [],
      initiative: r.initiative ?? "digest",
      quietHours: r.quietHours ?? null,
      urgent: r.urgent ?? false,
      gate: r.gate ?? null,
      caps: r.caps ?? { runsPerDay: null, usdPerDay: null, tokensPerRun: null },
      autonomy: r.autonomy ?? null,
      paused: r.paused ?? false,
      conversationId: conv.id,
      nextRunAt: nextRuns(r.trigger, new Date(), 1)[0] ?? null,
      lastSlot: new Date().toISOString(),
      triggerText: await triggerTextFor(r.trigger),
      webhookSecretHash: r.webhookSecretHash ?? null,
    })
    .returning();
  // Pointing a routine at a topic channel makes its agent join (§2.2).
  if (ch.kind === "topic") await joinChannel(ch.id, r.agentId);
  await appendLedger({ kind: "routine", summary: `Routine created: ${r.name}`, actor: r.createdByAgentId ?? "user", ref: { type: "routine", id } });
  publishRoutine(row!);
  void publishChannel(ch.id);
  return toRoutine(row!);
};

/**
 * Starts one routine run in its own conversation. Webhook and watch events are third-party input:
 * the run starts tainted (§2.7, §4.2), and events go in framed as data, not instructions.
 */
export const startRoutineRun = async (f: { routineId: string; slot: string; manual: boolean; events?: WatchEvent[]; moreEvents?: number }) => {
  const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, f.routineId)));
  if (!r) return { skipped: "gone" };
  await countRoutineRun(r.id);
  const events = f.events ?? [];
  const tainted = events.length > 0 || r.trigger.type === "webhook" || (r.trigger.type === "events" && !f.manual);
  const text = events.length
    ? eventsMessage(r, r.triggerText ?? "new events", events, f.moreEvents ?? 0)
    : `Routine "${r.name}" (${f.manual ? "run now" : `scheduled ${f.slot}`}):\n\n${r.prompt}`;
  return startAgentWork({
    agentId: r.agentId,
    channelId: r.postToChannelId,
    conversationId: r.conversationId,
    text,
    postId: null,
    from: "routine",
    fromAgentId: null,
    tainted,
    hops: 0,
    routineId: r.id,
    routineAutonomy: r.autonomy,
    origin: "routine",
    eventId: `routine-${r.id}-${f.slot}`,
  });
};
