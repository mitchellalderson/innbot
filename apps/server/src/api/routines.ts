import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { EV, Trigger, UpsertRoutineBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine } from "../db/scope";
import { sha256 } from "../lib/crypto";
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
    const rows = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.deleted, false))).orderBy(schema.routines.createdAt);
    return c.json(rows.filter((r) => (!agentId || r.agentId === agentId) && (!channelId || r.postToChannelId === channelId)).map(toRoutine));
  })
  .post("/routines", async (c) => {
    const b = await body(c, UpsertRoutineBody);
    b.trigger = await checkTrigger(b.trigger);
    if (!(await getAgentRow(b.agentId))) throw bad("Pick an agent.");
    if (!(await getChannelRow(b.postToChannelId))) throw bad("Pick where to post.");
    // Webhooks are user-created only; the secret is shown once.
    const secret = b.trigger.type === "webhook" ? randomBytes(24).toString("base64url") : null;
    const routine = await createRoutineRow({ ...b, webhookSecretHash: secret ? sha256(secret) : null });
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
  .post("/waits/:id/cancel", async (c) => {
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

/** Webhook trigger (stub-level): secret-protected, starts a tainted run. Mounted at /api/hooks. */
export const hooksApi = new Hono().post("/routines/:id", async (c) => {
  // Unauthenticated: the secret is the credential. The lookup crosses workspaces; the rest runs as the routine's owner.
  const [r] = await asSystem(() => db().select().from(schema.routines).where(eq(schema.routines.id, c.req.param("id"))));
  if (!r || r.deleted || r.trigger.type !== "webhook" || !r.webhookSecretHash || r.paused) throw notFound("Webhook");
  const given = sha256(c.req.header("x-innbot-secret") ?? c.req.query("secret") ?? "");
  if (!timingSafeEqual(Buffer.from(given), Buffer.from(r.webhookSecretHash))) return c.json({ error: { code: "forbidden", message: "Bad secret." } }, 403);
  const slot = `hook-${Math.floor(Date.now() / 1000)}`;
  await withActor({ orgId: r.orgId, userId: r.ownerUserId, role: "member" }, () =>
    send({ name: EV.routineFire, id: `${r.id}:${slot}`, data: { actor: eventActor(), routineId: r.id, slot, manual: false } }),
  );
  return c.json({ ok: true });
});
