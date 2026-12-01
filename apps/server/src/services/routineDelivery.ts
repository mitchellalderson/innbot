// Routine results (spec §4.1, §4.4, §4.5): post to the channel, then decide the push by initiative,
// the global dial and quiet hours. Quiet hours hold the delivery, not the run.
import { eq, inArray, sql } from "drizzle-orm";
import type { Initiative } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, tenant } from "../db/scope";
import { mentionableAgents } from "./agents";
import { bus } from "../lib/bus";
import { newId, truncate } from "../lib/ids";
import { parseMentions } from "../lib/routing";
import { asSystem, me, withActor } from "../lib/tenant";
import { inQuietHours, localDay, nextDigestAt, quietEndsAt } from "../lib/schedule";
import { decide, yes } from "../inngest/decisions";
import { createPost, getChannelRow, systemNote } from "./channels";
import { notifyMentioned, peopleMentioned } from "./mentions";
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
  const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, routineId)));
  if (!r || (r.paused && r.pausedReason === "budget")) return;
  const settings = await getSettings();
  const resumesAt = nextLocalMidnight(new Date(), settings.timezone);
  const [row] = await db().update(schema.routines).set({ paused: true, pausedReason: "budget", resumesAt }).where(mine(schema.routines, eq(schema.routines.id, routineId))).returning();
  await systemNote(r.postToChannelId, `${r.name} paused until tomorrow: ${why}.`);
  if (row) publishRoutine(row);
};

/** Checks today's caps for a routine. Returns a reason when a cap is reached. */
export const capReached = async (routineId: string): Promise<string | null> => {
  const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, routineId)));
  if (!r) return null;
  const settings = await getSettings();
  const [s] = await db()
    .select()
    .from(schema.spend)
    .where(mine(schema.spend, eq(schema.spend.day, localDay(new Date(), settings.timezone)), eq(schema.spend.key, `routine:${routineId}`)));
  if (r.caps.runsPerDay !== null && (s?.runs ?? 0) >= r.caps.runsPerDay) return `reached ${r.caps.runsPerDay} runs today`;
  if (r.caps.usdPerDay !== null && (s?.usd ?? 0) >= r.caps.usdPerDay) return `reached $${r.caps.usdPerDay.toFixed(2)} today`;
  return null;
};

export const countRoutineRun = async (routineId: string) => {
  const settings = await getSettings();
  await db()
    .insert(schema.spend)
    .values({ ...tenant(), userId: me(), day: localDay(new Date(), settings.timezone), key: `routine:${routineId}`, runs: 1 })
    .onConflictDoUpdate({ target: [schema.spend.orgId, schema.spend.userId, schema.spend.day, schema.spend.key], set: { runs: sql`${schema.spend.runs} + 1` } });
};

export const deliverRoutineResult = async (r: { routineId: string; runId: string; text: string; tainted: boolean; failed: string | null; nothingToReport?: boolean }) => {
  const d = db();
  const [routine] = await d.select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, r.routineId)));
  if (!routine) return;
  // Self-healing: count failures and empty reports in a row; at a threshold the agent diagnoses.
  const { classifyOutcome, recordRoutineOutcome } = await import("./selfHeal");
  await recordRoutineOutcome(routine.id, classifyOutcome(r)).catch(() => null);
  const settings = await getSettings();
  const now = new Date();
  const body = r.failed ? `Failed: ${truncate(r.failed, 400)}` : r.text.trim();

  if (!body) {
    // Says nothing if there is nothing to report.
    const [row] = await d.update(schema.routines).set({ lastRun: { at: now.toISOString(), status: "quiet", postId: null } }).where(mine(schema.routines, eq(schema.routines.id, routine.id))).returning();
    if (row) publishRoutine(row);
    await afterRun(routine.id);
    return;
  }

  const mentions = r.failed ? [] : parseMentions(body, await mentionableAgents()).filter((id) => id !== routine.agentId);
  const ch = await getChannelRow(routine.postToChannelId);
  const mentionUserIds = r.failed || !ch ? [] : (await peopleMentioned(ch, body)).here;
  const quietOutbox = await d.select({ n: sql<number>`count(*)::int` }).from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.runId, r.runId), eq(schema.outbox.status, "queued")));
  const waiting = quietOutbox[0]?.n ?? 0;
  const post = await createPost({
    channelId: routine.postToChannelId,
    conversationId: routine.conversationId,
    kind: "routine",
    authorAgentId: routine.agentId,
    authorLabel: routine.name,
    text: waiting ? `${body}\n\n${waiting} write${waiting === 1 ? " is" : "s are"} waiting in the outbox.` : body,
    mentions,
    mentionUserIds,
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
    .where(mine(schema.routines, eq(schema.routines.id, routine.id)))
    .returning();
  if (row) publishRoutine(row);

  if (ch) notifyMentioned(ch, post, routine.name);
  // Routine posts follow the channel's wake rules (§2.3, §4.3).
  if (mentions.length) await deliverPost(post, { hops: 0 });

  // The push.
  let level = effectiveInitiative(routine.initiative, settings.initiativeDial, settings.vacation);
  if (r.failed && !settings.vacation) level = "interrupt"; // failures always push
  if (level === "notify") {
    // A yes/no for the decision model. If it can't answer, interrupt (the safe side for news).
    const d = await decide({
      state: `Routine: ${routine.name}\nReport:\n${truncate(body, 3000)}`,
      questions: {
        interrupt: {
          type: "noul",
          instructions: "Is this report worth interrupting the user now, rather than waiting for the next digest?",
          criteria: { true: "Time-sensitive or important news.", false: "Routine news that can wait." },
        },
      },
    }).catch(() => null);
    level = !d || d.answers.interrupt?.type !== "noul" || yes(d.answers.interrupt) ? "interrupt" : "digest";
  }
  if (level === "silent") return afterRun(routine.id);

  const qh = routine.quietHours ?? settings.quietHours;
  if (!routine.urgent && inQuietHours(now, settings.timezone, qh)) {
    await d.insert(schema.deliveries).values({ ...tenant(), id: newId("dlv"), routineId: routine.id, postId: post.id, kind: "quiet", releaseAt: quietEndsAt(now, settings.timezone, qh) });
  } else if (level === "digest") {
    await d.insert(schema.deliveries).values({ ...tenant(), id: newId("dlv"), routineId: routine.id, postId: post.id, kind: "digest", releaseAt: nextDigestAt(now, settings.timezone) });
  } else {
    bus.publish({ type: "notify", kind: "routine", title: routine.name, body: truncate(body, 140), channelId: routine.postToChannelId, refId: post.id });
  }
  await afterRun(routine.id);
};

/** Once triggers turn themselves off; caps pause until tomorrow. */
const afterRun = async (routineId: string) => {
  const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, routineId)));
  if (!r) return;
  if (r.trigger.type === "once" && !r.paused) {
    const [row] = await db().update(schema.routines).set({ paused: true, pausedReason: "done", nextRunAt: null }).where(mine(schema.routines, eq(schema.routines.id, routineId))).returning();
    if (row) publishRoutine(row);
  }
  const why = await capReached(routineId);
  if (why) await pauseForBudget(routineId, why);
};

/** Releases held and digest deliveries that are due, combined per channel into one push. */
export const releaseDeliveries = async () => {
  const d = db();
  // The scan crosses workspaces; the push for each channel runs as the routine's owner.
  const { due, routines } = await asSystem(async () => {
    const due = await d
      .select()
      .from(schema.deliveries)
      .where(sql`${schema.deliveries.released} = false and ${schema.deliveries.releaseAt} <= now()`);
    const routines = due.length ? await d.select().from(schema.routines).where(inArray(schema.routines.id, [...new Set(due.map((x) => x.routineId))])) : [];
    return { due, routines };
  });
  if (due.length === 0) return 0;
  const byChannel = new Map<string, { orgId: string; channelId: string; list: typeof due }>();
  for (const dl of due) {
    const rt = routines.find((r) => r.id === dl.routineId && r.orgId === dl.orgId);
    if (!rt) continue;
    const key = `${dl.orgId}:${rt.ownerUserId}:${rt.postToChannelId}`;
    const g = byChannel.get(key) ?? { orgId: dl.orgId, channelId: rt.postToChannelId, list: [] };
    g.list.push(dl);
    byChannel.set(key, g);
  }
  for (const { orgId, channelId, list } of byChannel.values()) {
    const owner = routines.find((r) => r.id === list[0]!.routineId)!.ownerUserId;
    const names = [...new Set(list.map((l) => routines.find((r) => r.id === l.routineId)?.name ?? "Routine"))];
    withActor({ orgId, userId: owner, role: "member" }, () =>
      bus.publish({
        type: "notify",
        kind: "routine",
        title: list.length === 1 ? names[0]! : `${list.length} routine results`,
        body: names.join(", "),
        channelId,
        refId: list[0]!.postId,
      }),
    );
  }
  await asSystem(() => d.update(schema.deliveries).set({ released: true }).where(sql`${schema.deliveries.id} in ${due.map((x) => x.id)}`));
  return due.length;
};
