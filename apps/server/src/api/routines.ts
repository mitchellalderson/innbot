import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { EV, Trigger, UpsertRoutineBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, seenRoutines } from "../db/scope";
import { namesOf } from "../services/people";
import { me } from "../lib/tenant";
import { MAX_BODY_BYTES, RATE, openWebhookSecret, rateLimiter, sealWebhookSecret, verifyHook } from "../lib/webhooks";
import { appendLedger } from "../lib/ledger";
import { asSystem, eventActor, withActor } from "../lib/tenant";
import { isValidCron, nextRuns, scheduleText } from "../lib/schedule";
import { send } from "../inngest/client";
import { getAgentRow } from "../services/agents";
import { getChannelRow, joinChannel } from "../services/channels";
import { startAgentWork } from "../services/dispatch";
import { toRoutine, toWait } from "../services/map";
import { countRoutineRun } from "../services/routineDelivery";
import { createRoutineRow, getRoutineRow, publishRoutine } from "../services/routines";
import { applyFix, dismissFix, getFixRow, toRoutineFix } from "../services/selfHeal";
import { checkEventsTrigger, eventsTriggerText, resetWatch, triggerTextFor } from "../services/watches";
import { bus } from "../lib/bus";
import { bad, body, notFound } from "./http";

/** Checks a trigger; an events trigger comes back with its package id and declared params. */
const checkTrigger = async (t: z.infer<typeof Trigger>): Promise<z.infer<typeof Trigger>> => {
  if (t.type === "repeating" && !isValidCron(t.cron)) throw bad(`"${t.cron}" isn't a valid 5-field schedule.`);
  if (t.type === "once" && Number.isNaN(new Date(t.at).getTime())) throw bad("Give a valid date and time.");
  if (t.type === "events") {
    try {
      return await checkEventsTrigger(t);
    } catch (err) {
      throw bad((err as Error).message);
    }
  }
  return t;
};

export const routinesApi = new Hono()
  .get("/routines", async (c) => {
    const agentId = c.req.query("agentId");
    const channelId = c.req.query("channelId");
    // Yours, plus the team agents' routines (read-only: they run on their owner's keys).
    const rows = (await db().select().from(schema.routines).where(seenRoutines(schema.routines, eq(schema.routines.deleted, false))).orderBy(schema.routines.createdAt)).filter(
      (r) => (!agentId || r.agentId === agentId) && (!channelId || r.postToChannelId === channelId),
    );
    const names = await namesOf([...new Set(rows.filter((r) => r.ownerUserId !== me()).map((r) => r.ownerUserId))]);
    return c.json(rows.map((r) => (r.ownerUserId === me() ? toRoutine(r) : { ...toRoutine(r), canEdit: false, ownerName: names.get(r.ownerUserId) ?? null })));
  })
  .post("/routines", async (c) => {
    const b = await body(c, UpsertRoutineBody);
    b.trigger = await checkTrigger(b.trigger);
    if (!(await getAgentRow(b.agentId))) throw bad("Pick an agent.");
    if (!(await getChannelRow(b.postToChannelId))) throw bad("Pick where to post.");
    // Webhooks are user-created only; the secret is shown once.
    const secret = b.trigger.type === "webhook" ? randomBytes(24).toString("base64url") : null;
    const routine = await createRoutineRow({ ...b, webhookSecretHash: null });
    if (secret) {
      // Kept encrypted and bound to this routine, so signed deliveries can be checked (§4.2).
      const row = (await getRoutineRow(routine.id))!;
      await db().update(schema.routines).set({ webhookSecretHash: sealWebhookSecret(secret, row) }).where(mine(schema.routines, eq(schema.routines.id, row.id)));
    }
    return c.json({ routine, webhookSecret: secret });
  })
  .patch("/routines/:id", async (c) => {
    const b = await body(c, UpsertRoutineBody.partial());
    const r = await getRoutineRow(c.req.param("id"));
    if (!r) throw notFound("Routine");
    if (b.trigger) b.trigger = await checkTrigger(b.trigger);
    const now = new Date();
    const triggerText = b.trigger ? await triggerTextFor(b.trigger) : undefined;
    const [row] = await db()
      .update(schema.routines)
      .set({
        ...(b.agentId !== undefined ? { agentId: b.agentId } : {}),
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.prompt !== undefined ? { prompt: b.prompt } : {}),
        ...(b.trigger !== undefined ? { trigger: b.trigger, triggerText, nextRunAt: nextRuns(b.trigger, now, 1)[0] ?? null, lastSlot: now.toISOString() } : {}),
        ...(b.postToChannelId !== undefined ? { postToChannelId: b.postToChannelId } : {}),
        ...(b.alsoSendTo !== undefined ? { alsoSendTo: b.alsoSendTo } : {}),
        ...(b.initiative !== undefined ? { initiative: b.initiative } : {}),
        ...(b.quietHours !== undefined ? { quietHours: b.quietHours } : {}),
        ...(b.urgent !== undefined ? { urgent: b.urgent } : {}),
        ...(b.gate !== undefined ? { gate: b.gate } : {}),
        ...(b.caps !== undefined ? { caps: b.caps } : {}),
        // A routine's autonomy level can be set only by the user (this API is the user).
        ...(b.autonomy !== undefined ? { autonomy: b.autonomy } : {}),
      })
      .where(mine(schema.routines, eq(schema.routines.id, r.id)))
      .returning();
    // A new trigger starts its watch over: the next poll sets a fresh baseline.
    if (b.trigger) await resetWatch(r.id);
    if (b.postToChannelId) {
      const ch = await getChannelRow(b.postToChannelId);
      if (ch?.kind === "topic") await joinChannel(ch.id, row!.agentId);
    }
    if (b.autonomy !== undefined) await appendLedger({ kind: "routine", summary: `${r.name}: autonomy set to ${b.autonomy ?? "default"}`, actor: "user", ref: { type: "routine", id: r.id } });
    publishRoutine(row!);
    return c.json(toRoutine(row!));
  })
  .post("/routines/:id/run", async (c) => {
    const r = await getRoutineRow(c.req.param("id"));
    if (!r) throw notFound("Routine");
    // "Run now" is not blocked by caps, but counts.
    await countRoutineRun(r.id);
    const res = await startAgentWork({
      agentId: r.agentId,
      channelId: r.postToChannelId,
      conversationId: r.conversationId,
      text: `Routine "${r.name}" (run now):\n\n${r.prompt}`,
      postId: null,
      from: "routine",
      fromAgentId: null,
      tainted: false,
      hops: 0,
      routineId: r.id,
      routineAutonomy: r.autonomy,
      origin: "routine",
      eventId: `routine-${r.id}-manual-${Date.now()}`,
    });
    return c.json({ runId: res.runId });
  })
  .post("/routines/:id/pause", async (c) => {
    const [row] = await db().update(schema.routines).set({ paused: true, pausedReason: null }).where(mine(schema.routines, eq(schema.routines.id, c.req.param("id")))).returning();
    if (!row) throw notFound("Routine");
    publishRoutine(row);
    return c.json(toRoutine(row));
  })
  .post("/routines/:id/resume", async (c) => {
    const now = new Date();
    const r = await getRoutineRow(c.req.param("id"));
    if (!r) throw notFound("Routine");
    // Resuming doesn't replay the slots missed while paused.
    const [row] = await db()
      .update(schema.routines)
      .set({ paused: false, pausedReason: null, resumesAt: null, lastSlot: now.toISOString(), nextRunAt: nextRuns(r.trigger, now, 1)[0] ?? null })
      .where(mine(schema.routines, eq(schema.routines.id, r.id)))
      .returning();
    // Nor does it replay events from while it was paused: the watch sets a new baseline.
    await resetWatch(r.id);
    publishRoutine(row!);
    return c.json(toRoutine(row!));
  })
  .delete("/routines/:id", async (c) => {
    const [row] = await db().update(schema.routines).set({ deleted: true, paused: true }).where(mine(schema.routines, eq(schema.routines.id, c.req.param("id")))).returning();
    if (!row) throw notFound("Routine");
    await resetWatch(row.id);
    await appendLedger({ kind: "routine", summary: `Routine deleted: ${row.name}`, actor: "user", ref: { type: "routine", id: row.id } });
    return c.json({ ok: true });
  })
  .post("/routines/preview", async (c) => {
    const b = await body(c, z.object({ trigger: Trigger }));
    if (b.trigger.type === "events") {
      const t = await checkTrigger(b.trigger);
      return c.json({ text: await eventsTriggerText(t as Extract<typeof t, { type: "events" }>), next: [] });
    }
    return c.json({ text: scheduleText(b.trigger), next: nextRuns(b.trigger, new Date(), 3).map((d) => d.toISOString()) });
  })
  // Check an events routine's watch now (also how the admin forces a poll). The usual poll rules apply.
  .post("/routines/:id/poll", async (c) => {
    const r = await getRoutineRow(c.req.param("id"));
    if (!r) throw notFound("Routine");
    if (r.trigger.type !== "events") throw bad("Only routines on events can check for new events.");
    if (r.paused) throw bad("Resume the routine first.");
    const slot = `check-${Date.now()}`;
    await send({ name: EV.watchPoll, id: `${r.id}:${slot}`, data: { actor: eventActor(), routineId: r.id, slot } });
    return c.json({ ok: true });
  })
  // Self-healing: the user applies or dismisses a fix an agent proposed. Never applied any other way.
  .get("/routine-fixes/:id", async (c) => {
    const f = await getFixRow(c.req.param("id"));
    if (!f) throw notFound("Fix");
    return c.json(await toRoutineFix(f));
  })
  .post("/routine-fixes/:id/apply", async (c) => {
    const f = await getFixRow(c.req.param("id"));
    if (!f) throw notFound("Fix");
    if (f.status !== "proposed") throw bad(f.status === "applied" ? "This fix is already applied." : "This fix was dismissed.");
    return c.json(await toRoutineFix((await applyFix(f.id))!));
  })
  .post("/routine-fixes/:id/dismiss", async (c) => {
    const f = await dismissFix(c.req.param("id"));
    if (!f) throw notFound("Fix");
    return c.json(await toRoutineFix(f));
  })
  .post("/waits/:id/cancel", async (c) => {
    // Only a wait one of this user's agents set.
    const [mineW] = await db().select({ agentId: schema.waits.agentId }).from(schema.waits).where(inWs(schema.waits, eq(schema.waits.id, c.req.param("id"))));
    if (!mineW || !(await getAgentRow(mineW.agentId))) throw notFound("Wait");
    const [row] = await db()
      .update(schema.waits)
      .set({ status: "cancelled" })
      .where(inWs(schema.waits, eq(schema.waits.id, c.req.param("id")), eq(schema.waits.status, "waiting")))
      .returning();
    const [w] = row ? [row] : await db().select().from(schema.waits).where(inWs(schema.waits, eq(schema.waits.id, c.req.param("id"))));
    if (!w) throw notFound("Wait");
    if (row) await send({ name: EV.waitCancelled, data: { waitId: row.id } });
    bus.publish({ type: "wait.updated", wait: toWait(w) });
    return c.json(toWait(w));
  });

const hookAllowed = rateLimiter(RATE.perMinute);

/**
 * Webhook trigger (§4.2): signed or secret-protected, rate-limited, replays ignored; starts a tainted
 * run with the delivery as data. Mounted at /api/hooks. See lib/webhooks.ts for the protocol.
 */
export const hooksApi = new Hono().post("/routines/:id", async (c) => {
  const now = Date.now();
  const id = c.req.param("id");
  // Before any lookup, so a flood of guesses costs nothing.
  if (!hookAllowed(`ip:${c.req.header("x-forwarded-for") ?? "local"}:${id}`, now)) return c.json({ error: { code: "rate_limited", message: "Too many requests. Try again in a minute." } }, 429);
  if (Number(c.req.header("content-length") ?? 0) > MAX_BODY_BYTES) return c.json({ error: { code: "too_large", message: "The body is over 64 KB." } }, 413);
  const raw = await c.req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return c.json({ error: { code: "too_large", message: "The body is over 64 KB." } }, 413);
  // Unauthenticated: the secret is the credential. The lookup crosses workspaces; the rest runs as the routine's owner.
  const [r] = await asSystem(() => db().select().from(schema.routines).where(eq(schema.routines.id, id)));
  if (!r || r.deleted || r.trigger.type !== "webhook" || !r.webhookSecretHash || r.paused) throw notFound("Webhook");
  const verdict = verifyHook(
    {
      signature: c.req.header("x-innbot-signature"),
      timestamp: c.req.header("x-innbot-timestamp"),
      secret: c.req.header("x-innbot-secret"),
      delivery: c.req.header("x-innbot-delivery") ?? c.req.header("idempotency-key"),
    },
    raw,
    r.webhookSecretHash,
    openWebhookSecret(r.webhookSecretHash, r),
    now,
  );
  if (!verdict.ok) return c.json({ error: { code: verdict.status === 401 ? "unauthorized" : "forbidden", message: verdict.message } }, verdict.status);
  if (!hookAllowed(`routine:${r.id}`, now)) return c.json({ error: { code: "rate_limited", message: "Too many requests. Try again in a minute." } }, 429);
  let data: unknown = raw;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // Not JSON: passed on as text.
  }
  // The slot is the delivery's key: routine-fire's idempotency turns a replay into a no-op.
  const slot = `hook-${verdict.deliveryKey}`;
  await withActor({ orgId: r.orgId, userId: r.ownerUserId, role: "member" }, () =>
    send({
      name: EV.routineFire,
      id: `${r.id}:${slot}`,
      data: { actor: eventActor(), routineId: r.id, slot, manual: false, events: [{ id: verdict.deliveryKey, title: "Webhook delivery", data }] },
    }),
  );
  return c.json({ ok: true, delivery: verdict.deliveryKey }, 202);
});
