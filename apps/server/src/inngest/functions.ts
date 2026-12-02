// Plain Inngest functions beside the worker agent: routine scheduler and firing, waits, outbox,
// stop, and housekeeping.
import { and, eq, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { getSettings } from "../services/settings";
import { isoWeek, memoryGroups, postTidyNote, tidyGroup } from "../services/memoryTidy";
import { recordAndWake, reviewDoc } from "../services/docRefresh";
import { safeFetch } from "../lib/egress";
import { EV, type MessageEventData } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, TEAM_OWNER } from "../db/scope";
import { teamKeeper } from "../services/accounts";
import { bus } from "../lib/bus";
import { sha256 } from "../lib/crypto";
import { truncate } from "../lib/ids";
import { asSystem, eventActor, fromEventActor, withActor } from "../lib/tenant";
import { dueSlot, inQuietHours, nextRuns, quietEndsAt } from "../lib/schedule";
import { loopWakeText } from "../services/openLoops";
import { dueHeartbeats, runHeartbeat } from "../services/heartbeat";
import { systemNote } from "../services/channels";
import { startAgentWork } from "../services/dispatch";
import { toOutbox, toWait } from "../services/map";
import { capReached, countRoutineRun, pauseForBudget, releaseDeliveries } from "../services/routineDelivery";
import { publishRoutine, startRoutineRun } from "../services/routines";
import { finishRun, getConversation, getRunRow } from "../services/runs";

const STALE_RUN_MS = 3 * 3600_000;
const STALE_WAITING_MS = 12 * 3600_000;
import { awayBrief, connectorTestEvent, DOC_REVIEW, docReview, fileUploaded, heartbeatEvent, inngest, MEMORY_TIDY, MEMORY_TIDY_TEAM, memoryTidy, memoryTidyTeam, messageSent, outboxApproved, routineFire, runStop, topicCheck, topicSummarize, waitCancelled, waitCreated, watchPoll } from "./client";
import { driverKind, pauseIdleConnectorSandboxes, runConnectorTool, runConnectorWatch } from "../services/connectors";
import { dueWatchPolls, planWatchPoll, recordWatchPoll } from "../services/watches";
import { extractAndStore, markFailed } from "../services/files";
import { summarizeTopic } from "../services/sessions";
import { maybeHintTopicShift, postAwayBrief } from "../services/proactive";
import { loadRunCtx } from "./context";
import { worker } from "./agent";
import { executorFor } from "./tools";
import { mcpExecutorFor } from "./tools/mcp";
import type { ToolRunCtx } from "./tools/wrap";

// ---------- Routines ----------

/** Every minute: fire due slots (missed runs collapse into one), resume budget pauses, release deliveries. */
export const routineScheduler = inngest.createFunction(
  { id: "routine-scheduler", name: "Routine scheduler", triggers: [{ cron: "* * * * *" }], concurrency: { limit: 1 } },
  async ({ step }) => {
    const fires = await step.run("scan", async () => {
      const d = db();
      const now = new Date();
      // The scans cross workspaces; each per-row action runs as the routine's owner.
      const as = (r: { orgId: string; ownerUserId: string }) => ({ orgId: r.orgId, userId: r.ownerUserId, role: "member" as const });
      // Budget pauses end at the next local day.
      const resumed = await asSystem(() =>
        d
          .update(schema.routines)
          .set({ paused: false, pausedReason: null, resumesAt: null })
          .where(and(eq(schema.routines.pausedReason, "budget"), lt(schema.routines.resumesAt, now)))
          .returning(),
      );
      for (const r of resumed) withActor(as(r), () => publishRoutine(r));

      const rows = await asSystem(() => d.select().from(schema.routines).where(and(eq(schema.routines.paused, false), eq(schema.routines.deleted, false))));
      const out: { routineId: string; slot: string; orgId: string; ownerUserId: string }[] = [];
      for (const r of rows) {
        const after = r.lastSlot ? new Date(r.lastSlot) : r.createdAt;
        const slot = dueSlot(r.trigger, after, now);
        if (!slot) continue;
        out.push({ routineId: r.id, slot, orgId: r.orgId, ownerUserId: r.ownerUserId });
        await withActor(as(r), async () => {
          const [row] = await d
            .update(schema.routines)
            .set({ lastSlot: slot, nextRunAt: nextRuns(r.trigger, now, 1)[0] ?? null })
            .where(mine(schema.routines, eq(schema.routines.id, r.id)))
            .returning();
          if (row) publishRoutine(row);
        });
      }
      return out;
    });
    if (fires.length) {
      // A run cannot start twice for the same slot: the event id is routineId:slot.
      await step.sendEvent(
        "fire",
        fires.map((f) => ({
          name: EV.routineFire,
          id: `${f.routineId}:${f.slot}`,
          data: { actor: { orgId: f.orgId, initiatorUserId: f.ownerUserId }, routineId: f.routineId, slot: f.slot, manual: false },
        })),
      );
    }
    await step.run("housekeeping", async () => {
      await releaseDeliveries();
      // Safety net: a run whose end we never heard about must not spin forever (§9 lesson).
      const stale = await asSystem(() =>
        db()
          .select()
          .from(schema.runs)
          .where(
            or(
              and(inArray(schema.runs.status, ["queued", "running"]), lt(schema.runs.startedAt, new Date(Date.now() - STALE_RUN_MS))),
              // Waiting on children or an approval can legitimately take longer (children get 2h per wave).
              and(inArray(schema.runs.status, ["waiting_approval", "waiting_children"]), lt(schema.runs.startedAt, new Date(Date.now() - STALE_WAITING_MS))),
            ),
          ),
      );
      for (const r of stale) await withActor({ orgId: r.orgId, userId: r.initiatorUserId, role: "member" }, () => finishRun(r.id, "interrupted", "Lost track of this run."));
      const expired = await asSystem(() =>
        db()
          .update(schema.outbox)
          .set({ status: "expired" })
          .where(and(eq(schema.outbox.status, "queued"), lt(schema.outbox.expiresAt, new Date())))
          .returning(),
      );
      for (const o of expired) withActor({ orgId: o.orgId, userId: o.initiatorUserId, role: "member" }, () => bus.publish({ type: "outbox.updated", item: toOutbox(o) }));
    });
    return { fired: fires.length };
  },
);

/** One routine run: caps, gate, then a message into the routine's own conversation. */
export const routineRun = inngest.createFunction(
  {
    id: "routine-fire",
    name: "Routine run",
    triggers: [routineFire],
    idempotency: "event.data.routineId + ':' + event.data.slot",
    concurrency: { key: "event.data.routineId", limit: 1 },
  },
  async ({ event, step }) => {
    const { routineId, slot, manual } = event.data;
    const events = event.data.events ?? [];
    const moreEvents = event.data.moreEvents ?? 0;
    const pre = await step.run("check", async () => {
      const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, routineId)));
      if (!r || r.deleted) return { go: false as const, why: "gone" };
      if (r.paused && !manual) return { go: false as const, why: "paused" };
      // A routine runs as its owner, so it pauses once they can no longer use its agent (§3).
      const { getAgentRow } = await import("../services/agents");
      if (!(await getAgentRow(r.agentId))) {
        await db().update(schema.routines).set({ paused: true, pausedReason: "no_access" }).where(mine(schema.routines, eq(schema.routines.id, routineId)));
        return { go: false as const, why: "no access to its agent" };
      }
      // "Run now" is not blocked by caps, but counts.
      if (!manual) {
        const why = await capReached(routineId);
        if (why) {
          await pauseForBudget(routineId, why);
          return { go: false as const, why };
        }
      }
      // Gate (§4.2): a no-cost check. Here, a URL whose content must have changed. A broken gate lets the run go.
      if (r.gate && /^https?:\/\//.test(r.gate) && !manual) {
        try {
          const res = await safeFetch(r.gate, { signal: AbortSignal.timeout(15_000) });
          const h = sha256(await res.text());
          await db().update(schema.routines).set({ gateState: h }).where(mine(schema.routines, eq(schema.routines.id, routineId)));
          if (res.ok && r.gateState === h) {
            await db().update(schema.routines).set({ lastRun: { at: new Date().toISOString(), status: "quiet", postId: null } }).where(mine(schema.routines, eq(schema.routines.id, routineId)));
            return { go: false as const, why: "gate: nothing changed" };
          }
        } catch {
          /* broken gate: go ahead */
        }
      }
      return { go: true as const, why: null };
    });
    if (!pre.go) return { skipped: pre.why };

    return step.run("start", () => startRoutineRun({ routineId, slot, manual, events, moreEvents }));
  },
);

// ---------- On events: connector watches (§4.2) ----------

/**
 * Every minute: find routines whose watch is due and poll each in its own run. One cron over a
 * table of due times (not a sleep loop per routine) so pausing, deleting and editing a routine need
 * no cancellation: the next scan simply sees the change.
 */
export const watchScheduler = inngest.createFunction(
  { id: "watch-scheduler", name: "Watch scheduler", triggers: [{ cron: "* * * * *" }], concurrency: { limit: 1 } },
  async ({ step }) => {
    const due = await step.run("scan", () => dueWatchPolls());
    if (due.length) {
      await step.sendEvent(
        "poll",
        due.map((d) => ({ name: EV.watchPoll, id: `${d.routineId}:${d.slot}`, data: { actor: d.actor, routineId: d.routineId, slot: d.slot } })),
      );
    }
    return { polled: due.length };
  },
);

/** One poll: run the watch (read-only, through the host bridge), keep the cursor, fire once with the batch. */
export const watchPollRun = inngest.createFunction(
  {
    id: "watch-poll",
    name: "Watch poll",
    triggers: [watchPoll],
    idempotency: "event.data.routineId + ':' + event.data.slot",
    concurrency: { key: "event.data.routineId", limit: 1 },
    retries: 1,
  },
  async ({ event, step }) => {
    const { routineId, slot } = event.data;
    const plan = await step.run("plan", () => planWatchPoll(routineId));
    if (!plan.go) return { skipped: plan.why };
    const args = { packageId: plan.packageId, hash: plan.hash, watch: plan.watch, state: plan.state, params: plan.params };
    // With Inngest Sandboxes the driver's own steps are the durable record; WASM runs in one step.
    const result =
      driverKind() === "inngest-sandbox"
        ? await runConnectorWatch({ ...args, sandbox: { step } })
        : await step.run("watch", () => runConnectorWatch(args));
    const rec = await step.run("record", () => recordWatchPoll(routineId, plan.key, result as Parameters<typeof recordWatchPoll>[2]));
    if (rec.status !== "events") return { status: rec.status, error: result.error };
    // Nothing new means no model call; many new events share one run, which can't start twice.
    const fireSlot = `watch-${slot}`;
    await step.sendEvent("fire", {
      name: EV.routineFire,
      id: `${routineId}:${fireSlot}`,
      data: { actor: eventActor(), routineId, slot: fireSlot, manual: false, events: rec.events, moreEvents: rec.more },
    });
    return { status: rec.status, events: rec.events.length + rec.more };
  },
);

// ---------- Daily heartbeat per agent ----------

/**
 * Hourly: agents whose owner's local morning it is (outside quiet hours) get one heartbeat event a day.
 * The event id and the function's idempotency are agentId:day, so later hours of the window are no-ops.
 */
export const heartbeatScheduler = inngest.createFunction(
  { id: "heartbeat-scheduler", name: "Heartbeat scheduler", triggers: [{ cron: "7 * * * *" }], concurrency: { limit: 1 } },
  async ({ step }) => {
    const due = await step.run("scan", () => dueHeartbeats());
    if (due.length) {
      await step.sendEvent(
        "check",
        due.map((d) => ({ name: EV.heartbeat, id: `heartbeat-${d.agentId}-${d.day}`, data: { actor: d.actor, agentId: d.agentId, day: d.day } })),
      );
    }
    return { due: due.length };
  },
);

/** One agent's daily check: host code first; the agent is woken only when something needs it. */
export const heartbeatRun = inngest.createFunction(
  { id: "agent-heartbeat", name: "Agent heartbeat", triggers: [heartbeatEvent], idempotency: "event.data.agentId + ':' + event.data.day", retries: 2 },
  async ({ event, step }) => step.run("check", () => runHeartbeat(event.data.agentId, event.data.day)),
);

// ---------- Waits (§4.6) ----------

export const waitRunner = inngest.createFunction(
  {
    id: "wait-runner",
    name: "Wait",
    triggers: [waitCreated],
    cancelOn: [{ event: waitCancelled, match: "data.waitId" }],
  },
  async ({ event, step }) => {
    const waitId = event.data.waitId;
    const w = await step.run("load", async () => {
      const [row] = await db().select().from(schema.waits).where(inWs(schema.waits, eq(schema.waits.id, waitId)));
      return row ? { ...row, expiresAt: row.expiresAt.toISOString(), spec: row.spec as { minutes: number | null; url: string | null; contains: string | null } } : null;
    });
    if (!w || w.status !== "waiting") return { skipped: true };

    let outcome: { fired: boolean; detail: string } = { fired: false, detail: "Time ran out." };
    if (w.kind === "delay") {
      await step.sleepUntil("delay", new Date(w.expiresAt));
      outcome = { fired: true, detail: "The time is up." };
      // A follow-up (open loop) is held through the owner's quiet hours, like a routine delivery.
      if (w.origin === "loop") {
        const until = await step.run("quiet-hours", async () => {
          const s = await getSettings();
          const now = new Date();
          return inQuietHours(now, s.timezone, s.quietHours) ? quietEndsAt(now, s.timezone, s.quietHours).toISOString() : null;
        });
        if (until) await step.sleepUntil("after-quiet-hours", new Date(until));
      }
    } else if (w.kind === "url" && w.spec.url) {
      // No model calls while waiting: poll the address every 5 minutes.
      for (let i = 0; i < 300; i++) {
        const hit = await step.run(`check-${i}`, async () => {
          try {
            const res = await safeFetch(w.spec.url!, { signal: AbortSignal.timeout(15_000) });
            const text = await res.text();
            const ok = w.spec.contains ? text.includes(w.spec.contains) : res.ok;
            return { ok, status: res.status };
          } catch (err) {
            return { ok: false, status: 0, error: String(err) };
          }
        });
        if (hit.ok) {
          outcome = { fired: true, detail: `${w.spec.url} ${w.spec.contains ? `now contains "${w.spec.contains}"` : `answered ${hit.status}`}.` };
          break;
        }
        if (Date.now() + 5 * 60_000 > new Date(w.expiresAt).getTime()) break;
        await step.sleep(`sleep-${i}`, "5m");
      }
    }

    return step.run("fire", async () => {
      const [row] = await db()
        .update(schema.waits)
        .set({ status: outcome.fired ? "fired" : "expired" })
        .where(inWs(schema.waits, eq(schema.waits.id, waitId), eq(schema.waits.status, "waiting")))
        .returning();
      if (!row) return { skipped: "cancelled" };
      bus.publish({ type: "wait.updated", wait: toWait(row) });
      const loop = row.origin === "loop";
      // One run in the same conversation; a busy one reads it at its next step. A follow-up from a
      // tainted run wakes a tainted run: the loop's text came from it.
      return startAgentWork({
        agentId: row.agentId,
        channelId: row.channelId,
        conversationId: row.conversationId,
        text: loop ? loopWakeText(row.description, row.createdAt) : `Wait ${outcome.fired ? "finished" : "timed out"}: ${row.description}\n${outcome.detail}`,
        postId: null,
        from: "wait",
        fromAgentId: null,
        tainted: row.tainted,
        hops: 0,
        origin: loop ? "loop" : "wait",
        eventId: `wait-${row.id}`,
      });
    });
  },
);

// ---------- Outbox (§2.6): an approved write runs exactly once ----------

export const outboxExecute = inngest.createFunction(
  { id: "outbox-execute", name: "Outbox write", triggers: [outboxApproved], idempotency: "event.data.outboxId" },
  async ({ event, step }) => {
    return step.run("execute", async () => {
      const [item] = await db().select().from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.id, event.data.outboxId)));
      if (!item || item.status !== "approved") return { skipped: true };
      const run = await getRunRow(item.runId);
      const conv = await getConversation(item.conversationId);
      if (!run || !conv) return { skipped: true };
      const data: MessageEventData = {
        actor: eventActor(),
        conversationId: run.conversationId,
        agentId: run.agentId,
        configVersion: run.configVersion,
        channelId: run.channelId,
        runId: run.id,
        text: "",
        postId: null,
        from: "system",
        fromAgentId: null,
        tainted: run.tainted,
        hops: 0,
        parent: null,
        routineId: run.routineId,
      };
      const ctx = await loadRunCtx({ data });
      let exec = executorFor(item.tool, ctx);
      if (!exec) {
        // An MCP write: only against the same server host the approval showed.
        const [appr] = item.approvalId ? await db().select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.id, item.approvalId))) : [];
        exec = await mcpExecutorFor(item.tool, ctx, appr?.host ?? null);
      }
      const c: ToolRunCtx = { run: ctx, runId: run.id, callId: `obx_${item.id}` };
      let status: "done" | "failed" = "done";
      let result = "";
      try {
        if (!exec) throw new Error(`No executor for ${item.tool}`);
        result = JSON.stringify((await exec(event.data.input ?? item.input, c)) ?? null);
      } catch (err) {
        status = "failed";
        result = String((err as Error)?.message ?? err);
      }
      const [row] = await db().update(schema.outbox).set({ status, result: truncate(result, 4000) }).where(inWs(schema.outbox, eq(schema.outbox.id, item.id))).returning();
      if (row) bus.publish({ type: "outbox.updated", item: toOutbox(row) });
      await systemNote(item.channelId, status === "done" ? `Done: ${item.summary}` : `Failed: ${item.summary}. ${truncate(result, 200)}`);
      return { status };
    });
  },
);

// ---------- New topic ----------

/** Writes the carry-over summary for a New topic in the background. Idempotent per divider. */
export const topicSummarizer = inngest.createFunction(
  { id: "topic-summarize", name: "Summarise last topic", triggers: [topicSummarize], retries: 2 },
  async ({ event, step }) => {
    const text = await step.run("summarize", () => summarizeTopic(event.data.channelId, event.data.sessionIds));
    return { chars: text.length };
  },
);

// ---------- Proactive help ----------

/** Checks a user's message in Home or a DM for a change of subject; may post a "New topic?" hint. */
export const topicShiftCheck = inngest.createFunction(
  { id: "topic-shift-check", name: "Check for a new topic", triggers: [topicCheck], retries: 1 },
  async ({ event, step }) => ({ hinted: await step.run("check", () => maybeHintTopicShift(event.data.postId)) }),
);

/** The day's "While you were away" brief in Home. One per person per day (event id). */
export const awayBriefRun = inngest.createFunction(
  { id: "away-brief", name: "While you were away", triggers: [awayBrief], retries: 1 },
  async ({ event, step }) => ({ postId: await step.run("brief", () => postAwayBrief(new Date(event.data.since))) }),
);

// ---------- Stop ----------

/** Stops the live run of a conversation's thread. */
export const runStopper = inngest.createFunction(
  { id: "run-stop", name: "Stop run", triggers: [runStop] },
  async ({ event }) => {
    await worker.thread(event.data.conversationId).stop();
    return { ok: true };
  },
);

/** Extracts an uploaded file's text, pages and outline. Bytes stay in the store; step output is a summary. */
export const fileExtract = inngest.createFunction(
  {
    id: "file-extract",
    name: "Extract file text",
    triggers: [fileUploaded],
    retries: 2,
    idempotency: "event.data.fileId",
    onFailure: async ({ event, error }) => {
      const orig = (event.data as { event?: { data?: { fileId?: string; actor?: Parameters<typeof fromEventActor>[0] } } }).event?.data;
      if (!orig?.fileId) return;
      const fileId = orig.fileId;
      const fail = () => markFailed(fileId, plainExtractError(error.message));
      await (orig.actor ? withActor(fromEventActor(orig.actor), fail) : fail());
    },
  },
  async ({ event, step }) => step.run("extract", () => extractAndStore(event.data.fileId)),
);

/** One plain sentence for a failed extraction. */
const plainExtractError = (msg: string) =>
  /password|encrypt/i.test(msg) ? "This file is password-protected." : /zip|corrupt|invalid|damaged|end of central/i.test(msg) ? "This file looks damaged." : "Couldn't read the text in this file.";

// ---------- Lost messages ----------

/** How long a new run may stay queued before its message is sent again. */
export const REDELIVER_AFTER = "45s";
const REDELIVERIES = 2;

/**
 * A message that reaches a thread just as its run is ending can be forwarded into that run after its
 * last read, and is then never seen: its run row stays "queued" and the UI spins. If a new run is
 * still unclaimed after a while, its message is sent again (the thread is quiet by then, so it starts
 * a run); after that the row is closed as interrupted rather than left spinning.
 */
export const queuedWatchdog = inngest.createFunction(
  { id: "queued-watchdog", name: "Queued run watchdog", triggers: [messageSent], idempotency: "event.data.runId" },
  async ({ event, step }) => {
    const data = event.data;
    for (let attempt = 1; attempt <= REDELIVERIES + 1; attempt++) {
      await step.sleep(`wait-${attempt}`, REDELIVER_AFTER);
      const status = await step.run(`check-${attempt}`, async () => (await getRunRow(data.runId))?.status ?? null);
      if (status !== "queued") return { status };
      if (attempt > REDELIVERIES) {
        await step.run("give-up", () => finishRun(data.runId, "interrupted", "This message wasn't picked up. Send it again."));
        return { status: "interrupted" };
      }
      await step.sendEvent(`redeliver-${attempt}`, { name: EV.message, data, id: `${data.runId}-redeliver-${attempt}` });
    }
    return { status: "queued" };
  },
);

/**
 * A connector test from the Test button, run where connectors really run: in an Inngest Sandbox when
 * that's the driver (always on Cloud). The API waits on the test row it named; tests don't retry.
 */
export const connectorTestRun = inngest.createFunction(
  { id: "connector-test", name: "Connector test", triggers: [connectorTestEvent], retries: 0, idempotency: "event.data.testRunId" },
  async ({ event, step }) => {
    const d = event.data;
    const args = { packageId: d.packageId, hash: d.hash, tool: d.tool, input: d.input, account: d.account, mode: "test" as const, testRunId: d.testRunId };
    const res =
      driverKind() === "inngest-sandbox"
        ? await runConnectorTool({ ...args, sandbox: { step } })
        : await step.run("test", () => runConnectorTool(args));
    return { ok: res.ok, driver: res.driver };
  },
);

/**
 * Every 5 minutes: pause connector sandboxes with no call for 5 minutes. A sandbox has one hour of
 * active runtime and idle running time counts; paused time doesn't, and the next call resumes it.
 */
export const connectorSandboxIdleSweep = inngest.createFunction(
  { id: "connector-sandbox-idle-sweep", name: "Pause idle connector sandboxes", triggers: [{ cron: "*/5 * * * *" }], concurrency: { limit: 1 }, retries: 0 },
  async ({ step }) => (driverKind() === "inngest-sandbox" ? pauseIdleConnectorSandboxes(step) : { paused: [], busy: [] }),
);

// ---------- Weekly housekeeping ----------

/**
 * Nightly at 03:00 UTC: one tidy-up per person per night, plus one per workspace for team memory (the
 * event ids make a second send a no-op). A group with nothing new since its last tidy-up costs no model call.
 */
export const memoryTidyScheduler = inngest.createFunction(
  { id: "memory-tidy-scheduler", name: "Memory tidy-up scheduler", triggers: [{ cron: "0 3 * * *" }], concurrency: { limit: 1 } },
  async ({ step }) => {
    const week = new Date().toISOString().slice(0, 10);
    const people = await step.run("scan", () =>
      // Team memory isn't tidied by any one person's run.
      asSystem(() => db().selectDistinct({ orgId: schema.memories.orgId, userId: schema.memories.userId }).from(schema.memories).where(and(isNull(schema.memories.deletedAt), ne(schema.memories.userId, TEAM_OWNER)))),
    );
    if (people.length) {
      await step.sendEvent(
        "tidy",
        people.map((p) => ({ name: MEMORY_TIDY, id: `memtidy:${p.orgId}:${p.userId}:${week}`, data: { actor: { orgId: p.orgId, initiatorUserId: p.userId }, week } })),
      );
    }
    // Team memory: tidied as each workspace's keeper.
    const teams = await step.run("scan-team", async () => {
      const orgs = await asSystem(() => db().selectDistinct({ orgId: schema.memories.orgId }).from(schema.memories).where(and(isNull(schema.memories.deletedAt), eq(schema.memories.userId, TEAM_OWNER))));
      return Promise.all(orgs.map(async (o) => ({ orgId: o.orgId, keeper: (await teamKeeper(o.orgId)).userId })));
    });
    if (teams.length) {
      await step.sendEvent(
        "tidy-team",
        teams.map((t) => ({ name: MEMORY_TIDY_TEAM, id: `memtidy-team:${t.orgId}:${week}`, data: { actor: { orgId: t.orgId, initiatorUserId: t.keeper, role: "owner" }, week } })),
      );
    }
    return { people: people.length, teams: teams.length, week };
  },
);

/** Team memory's tidy-up: the same rules as a person's, on the team's notes, with no note in anyone's Home. */
export const memoryTidyTeamRun = inngest.createFunction(
  { id: "memory-tidy-team", name: "Team memory tidy-up", triggers: [memoryTidyTeam], idempotency: "event.data.actor.orgId + ':' + event.data.week", retries: 2 },
  async ({ event, step }) => {
    const { week } = event.data;
    const groups = await step.run("groups", async () => ((await getSettings()).memoryTidy === false ? null : memoryGroups(TEAM_OWNER)));
    if (!groups) return { skipped: "off" };
    let merged = 0;
    let flagged = 0;
    for (const g of groups) {
      const r = await step.run(`tidy-${g}`, () => tidyGroup(g, week, TEAM_OWNER));
      merged += r?.merged ?? 0;
      flagged += r?.flagged ?? 0;
    }
    return { merged, flagged };
  },
);

/** One person's tidy-up: each group in its own step, then one quiet line in Home. */
export const memoryTidyRun = inngest.createFunction(
  {
    id: "memory-tidy",
    name: "Memory tidy-up",
    triggers: [memoryTidy],
    idempotency: "event.data.actor.orgId + ':' + event.data.actor.initiatorUserId + ':' + event.data.week",
    retries: 2,
  },
  async ({ event, step }) => {
    const { week } = event.data;
    const groups = await step.run("groups", async () => ((await getSettings()).memoryTidy === false ? null : memoryGroups()));
    if (!groups) return { skipped: "off" };
    let merged = 0;
    let flagged = 0;
    for (const g of groups) {
      const r = await step.run(`tidy-${g}`, () => tidyGroup(g, week));
      merged += r?.merged ?? 0;
      flagged += r?.flagged ?? 0;
    }
    await step.run("note", () => postTidyNote(merged, flagged));
    return { merged, flagged };
  },
);

/** Mondays 04:00 UTC: check each doc that has an owning agent, once per doc per week. */
export const docReviewScheduler = inngest.createFunction(
  { id: "doc-review-scheduler", name: "Stale doc sections scheduler", triggers: [{ cron: "0 4 * * 1" }], concurrency: { limit: 1 } },
  async ({ step }) => {
    const week = isoWeek(new Date());
    const docs = await step.run("scan", () =>
      asSystem(() =>
        db()
          .select({ id: schema.docs.id, orgId: schema.docs.orgId, ownerUserId: schema.docs.ownerUserId })
          .from(schema.docs)
          .where(and(isNull(schema.docs.deletedAt), isNotNull(schema.docs.ownerAgentId))),
      ),
    );
    if (docs.length) {
      // The team's docs are reviewed as the team's keeper.
      const owners = await step.run("owners", async () =>
        Promise.all(docs.map(async (d) => (d.ownerUserId === TEAM_OWNER ? (await teamKeeper(d.orgId)).userId : d.ownerUserId))),
      );
      await step.sendEvent(
        "review",
        docs.map((d, i) => ({ name: DOC_REVIEW, id: `docreview:${d.id}:${week}`, data: { actor: { orgId: d.orgId, initiatorUserId: owners[i]! }, docId: d.id, week } })),
      );
    }
    return { docs: docs.length, week };
  },
);

/** One doc: work out what's stale (a model call only with newer evidence), then wake its agent once. */
export const docReviewRun = inngest.createFunction(
  { id: "doc-review", name: "Stale doc sections", triggers: [docReview], idempotency: "event.data.docId + ':' + event.data.week", retries: 2 },
  async ({ event, step }) => {
    const { docId, week } = event.data;
    const plan = await step.run("check", async () => ((await getSettings()).docRefresh === false ? null : reviewDoc(docId, week, new Date())));
    if (!plan) return { skipped: true };
    const runId = await step.run("wake", () => recordAndWake(plan, week));
    return { stale: plan.stale.length, checked: plan.checked, runId };
  },
);

export const functions = [connectorSandboxIdleSweep, memoryTidyScheduler, memoryTidyRun, memoryTidyTeamRun, docReviewScheduler, docReviewRun, connectorTestRun, routineScheduler, routineRun, watchScheduler, watchPollRun, waitRunner, outboxExecute, runStopper, topicSummarizer, fileExtract, queuedWatchdog, topicShiftCheck, awayBriefRun, heartbeatScheduler, heartbeatRun];


