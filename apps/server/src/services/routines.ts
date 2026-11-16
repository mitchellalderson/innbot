import { eq } from "drizzle-orm";
import type { Autonomy, Initiative, Routine, Trigger } from "@innbot/shared";
import { db, schema } from "../db/client";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { nextRuns } from "../lib/schedule";
import { getChannelRow, joinChannel, publishChannel } from "./channels";
import { toRoutine } from "./map";
import { createConversation } from "./runs";

export const getRoutineRow = async (id: string) => {
  const [row] = await db().select().from(schema.routines).where(eq(schema.routines.id, id));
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
