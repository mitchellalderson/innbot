// Routine results (spec §4.1, §4.4, §4.5): post to the channel, then decide the push by initiative,
// the global dial and quiet hours. Quiet hours hold the delivery, not the run.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Initiative } from "@innbot/shared";
import { db, schema } from "../db/client";
import { bus } from "../lib/bus";
import { newId, truncate } from "../lib/ids";
import { parseMentions } from "../lib/routing";
import { inQuietHours, localDay, nextDigestAt, quietEndsAt } from "../lib/schedule";
import { oneShot } from "../inngest/models";
import { createPost, systemNote } from "./channels";
import { deliverPost } from "./dispatch";
import { publishRoutine } from "./routines";
import { getSettings } from "./settings";

const LEVELS: Initiative[] = ["silent", "digest", "notify", "interrupt"];

/** The initiative in force after the global dial (quieter ↔ louder) and vacation. */
export const effectiveInitiative = (level: Initiative, dial: number, vacation: boolean): Initiative => {
  if (vacation) return "silent";
  const i = Math.max(0, Math.min(LEVELS.length - 1, LEVELS.indexOf(level) + dial));
  return LEVELS[i]!;
};

const nextLocalMidnight = (now: Date, tz: string) => {
  const day = localDay(now, tz);
  let t = new Date(now.getTime() + 60_000);
  while (localDay(t, tz) === day) t = new Date(t.getTime() + 15 * 60_000);
  return t;
};

/** Pauses a routine for the rest of the day with exactly one notice (§4.5). */
export const pauseForBudget = async (routineId: string, why: string) => {
  const [r] = await db().select().from(schema.routines).where(eq(schema.routines.id, routineId));
  if (!r || (r.paused && r.pausedReason === "budget")) return;
  const settings = await getSettings();
  const resumesAt = nextLocalMidnight(new Date(), settings.timezone);
  const [row] = await db().update(schema.routines).set({ paused: true, pausedReason: "budget", resumesAt }).where(eq(schema.routines.id, routineId)).returning();
  await systemNote(r.postToChannelId, `${r.name} paused until tomorrow: ${why}.`);
  if (row) publishRoutine(row);
};

/** Checks today's caps for a routine. Returns a reason when a cap is reached. */
export const capReached = async (routineId: string): Promise<string | null> => {
  const [r] = await db().select().from(schema.routines).where(eq(schema.routines.id, routineId));
  if (!r) return null;
  const settings = await getSettings();
  const [s] = await db()
    .select()
    .from(schema.spend)
    .where(and(eq(schema.spend.day, localDay(new Date(), settings.timezone)), eq(schema.spend.key, `routine:${routineId}`)));
  if (r.caps.runsPerDay !== null && (s?.runs ?? 0) >= r.caps.runsPerDay) return `reached ${r.caps.runsPerDay} runs today`;
  if (r.caps.usdPerDay !== null && (s?.usd ?? 0) >= r.caps.usdPerDay) return `reached $${r.caps.usdPerDay.toFixed(2)} today`;
  return null;
};

export const countRoutineRun = async (routineId: string) => {
  const settings = await getSettings();
  await db()
    .insert(schema.spend)
    .values({ day: localDay(new Date(), settings.timezone), key: `routine:${routineId}`, runs: 1 })
    .onConflictDoUpdate({ target: [schema.spend.day, schema.spend.key], set: { runs: sql`${schema.spend.runs} + 1` } });
};

export const deliverRoutineResult = async (r: { routineId: string; runId: string; text: string; tainted: boolean; failed: string | null }) => {
  const d = db();
  const [routine] = await d.select().from(schema.routines).where(eq(schema.routines.id, r.routineId));
  if (!routine) return;
  const settings = await getSettings();
  const now = new Date();
  const body = r.failed ? `Failed: ${truncate(r.failed, 400)}` : r.text.trim();

  if (!body) {
    // Says nothing if there is nothing to report.
    const [row] = await d.update(schema.routines).set({ lastRun: { at: now.toISOString(), status: "quiet", postId: null } }).where(eq(schema.routines.id, routine.id)).returning();
    if (row) publishRoutine(row);
    await afterRun(routine.id);
    return;
  }

  const agentRows = await d.select({ id: schema.agents.id, slug: schema.agents.slug }).from(schema.agents);
  const mentions = r.failed ? [] : parseMentions(body, agentRows).filter((id) => id !== routine.agentId);
  const quietOutbox = await d.select({ n: sql<number>`count(*)::int` }).from(schema.outbox).where(and(eq(schema.outbox.runId, r.runId), eq(schema.outbox.status, "queued")));
  const waiting = quietOutbox[0]?.n ?? 0;
  const post = await createPost({
    channelId: routine.postToChannelId,
    conversationId: routine.conversationId,
    kind: "routine",
    authorAgentId: routine.agentId,
    authorLabel: routine.name,
    text: waiting ? `${body}\n\n${waiting} write${waiting === 1 ? " is" : "s are"} waiting in the outbox.` : body,
    mentions,
    runId: r.runId,
    tainted: r.tainted,
    urgent: routine.urgent,
    attachments: [{ type: "routine_card", routineId: routine.id }],
    hops: 0,
  });
  const [row] = await d
    .update(schema.routines)
    .set({
      lastRun: { at: now.toISOString(), status: r.failed ? "failed" : "ok", postId: post.id },
      ...(r.failed ? {} : { lastReport: body, lastReportTainted: r.tainted }),
    })
    .where(eq(schema.routines.id, routine.id))
    .returning();
  if (row) publishRoutine(row);

  // Routine posts follow the channel's wake rules (§2.3, §4.3).
  if (mentions.length) await deliverPost(post, { hops: 0 });

  // The push.
  let level = effectiveInitiative(routine.initiative, settings.initiativeDial, settings.vacation);
  if (r.failed && !settings.vacation) level = "interrupt"; // failures always push
  if (level === "notify") {
    const decide = await oneShot({
      system: "Decide whether a routine's report is worth interrupting the user now, or can wait for the next digest. Interrupt only for time-sensitive or important news.",
      prompt: `Routine: ${routine.name}\nReport:\n${truncate(body, 3000)}`,
      output: z.object({ interrupt: z.boolean() }),
    }).catch(() => ({ interrupt: true }));
    level = decide.interrupt ? "interrupt" : "digest";
  }
  if (level === "silent") return afterRun(routine.id);

  const qh = routine.quietHours ?? settings.quietHours;
  if (!routine.urgent && inQuietHours(now, settings.timezone, qh)) {
    await d.insert(schema.deliveries).values({ id: newId("dlv"), routineId: routine.id, postId: post.id, kind: "quiet", releaseAt: quietEndsAt(now, settings.timezone, qh) });
  } else if (level === "digest") {
    await d.insert(schema.deliveries).values({ id: newId("dlv"), routineId: routine.id, postId: post.id, kind: "digest", releaseAt: nextDigestAt(now, settings.timezone) });
  } else {
    bus.publish({ type: "notify", kind: "routine", title: routine.name, body: truncate(body, 140), channelId: routine.postToChannelId, refId: post.id });
  }
  await afterRun(routine.id);
};

/** Once triggers turn themselves off; caps pause until tomorrow. */
const afterRun = async (routineId: string) => {
  const [r] = await db().select().from(schema.routines).where(eq(schema.routines.id, routineId));
  if (!r) return;
  if (r.trigger.type === "once" && !r.paused) {
    const [row] = await db().update(schema.routines).set({ paused: true, pausedReason: "done", nextRunAt: null }).where(eq(schema.routines.id, routineId)).returning();
    if (row) publishRoutine(row);
  }
  const why = await capReached(routineId);
  if (why) await pauseForBudget(routineId, why);
};

/** Releases held and digest deliveries that are due, combined per channel into one push. */
export const releaseDeliveries = async () => {
  const d = db();
  const due = await d
    .select()
    .from(schema.deliveries)
    .where(and(eq(schema.deliveries.released, false), sql`${schema.deliveries.releaseAt} <= now()`));
  if (due.length === 0) return 0;
  const routines = await d.select().from(schema.routines);
  const byChannel = new Map<string, typeof due>();
  for (const dl of due) {
    const ch = routines.find((r) => r.id === dl.routineId)?.postToChannelId;
    if (!ch) continue;
    byChannel.set(ch, [...(byChannel.get(ch) ?? []), dl]);
  }
  for (const [channelId, list] of byChannel) {
    const names = [...new Set(list.map((l) => routines.find((r) => r.id === l.routineId)?.name ?? "Routine"))];
    bus.publish({
      type: "notify",
      kind: "routine",
      title: list.length === 1 ? names[0]! : `${list.length} routine results`,
      body: names.join(", "),
      channelId,
      refId: list[0]!.postId,
    });
  }
  await d.update(schema.deliveries).set({ released: true }).where(sql`${schema.deliveries.id} in ${due.map((x) => x.id)}`);
  return due.length;
};
