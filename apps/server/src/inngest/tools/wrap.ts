// Tool wrapper: every tool has an effect, records itself as a work-card line, and writes go through
// the effect-aware approval gate (spec §3.4, §2.6). The host decides, never the model.
import { step } from "inngest";
import { tool } from "inngest/experimental";
import { agent } from "inngest/experimental/agents";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Effect } from "@innbot/shared";
import type { z } from "zod";
import { db, schema } from "../../db/client";
import { inWs, mine, tenant } from "../../db/scope";
import { me } from "../../lib/tenant";
import { bus } from "../../lib/bus";
import { sha256 } from "../../lib/crypto";
import { newId, truncate } from "../../lib/ids";
import { LEARN_WINDOW_MS, approvalTarget, decideApproval } from "../../lib/approvals";
import { inQuietHours } from "../../lib/schedule";
import { toApproval, toOutbox, toToolCall } from "../../services/map";
import { createPost, publishChannel } from "../../services/channels";
import { getRunRow, setPhase, taintRun, updateRun } from "../../services/runs";
import { getSettings } from "../../services/settings";
import { publishAgent } from "../../services/agents";
import type { RunCtx } from "../context";

export const APPROVAL_TIMEOUT = "2m";
export const OUTBOX_TTL_MS = 72 * 3600_000;

export interface ToolRunCtx {
  run: RunCtx;
  runId: string;
  callId: string;
}

export interface GateInfo {
  host?: string | null;
  account?: string | null;
  movesMoney?: boolean;
  /** Why it is asking, in the agent's frame. */
  reason?: string;
  /** Asks every time, once only, whatever the autonomy or grants. */
  alwaysAsk?: boolean;
  /** What the call acts on, for learning from approvals ("connector:slack/post_message"). */
  target?: string | null;
}

export interface ToolSpec<I> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  /** A JSON Schema object given to the model instead of `input` (MCP tools bring their own). */
  inputSchema?: Record<string, unknown>;
  effect: Effect | ((input: I) => Effect | Promise<Effect>);
  summary: (input: I) => string;
  /** Marks the result as outside text for the model (SDK untrusted wrapper). */
  untrusted?: (input: I) => string;
  /**
   * Gated tools: the side effect is `execute`, run once inside a step after the gate allows it, or
   * later from the outbox. `gate` returns host/account facts for the approval card.
   */
  gate?: (input: I, ctx: ToolRunCtx) => Promise<GateInfo>;
  execute?: (input: I, ctx: ToolRunCtx, durable?: DurableCtx) => Promise<unknown>;
  /**
   * When true for an input, `execute` runs at the tool group's level instead of inside one
   * `step.run`, and gets the global `step` so it can run durable steps of its own (step.sandbox).
   * Everything it does outside those steps re-runs on replay, so only opt in when its side effects
   * are steps.
   */
  durableExecute?: (input: I) => boolean;
  /** Ungated tools. May use the global `step` when `group` is true. */
  run?: (input: I, ctx: ToolRunCtx) => Promise<unknown>;
  group?: boolean;
}

export interface DurableCtx {
  step: typeof step;
}

/** Write executors by tool name, for running an approved outbox item later (exactly once). */
export const executors = new Map<string, (input: unknown, ctx: ToolRunCtx) => Promise<unknown>>();

const display = (v: unknown) => truncate(typeof v === "string" ? v : JSON.stringify(v ?? null, null, 1) ?? "", 2000);

/** The open work card of a run, created by the handler at batch start. */
const openWorkCard = async (runId: string, channelId: string) => {
  const [card] = await db()
    .select()
    .from(schema.workCards)
    .where(inWs(schema.workCards, eq(schema.workCards.runId, runId), isNull(schema.workCards.endedAt)))
    .orderBy(desc(schema.workCards.startedAt))
    .limit(1);
  if (card) return card.id;
  const id = newId("wc");
  await db().insert(schema.workCards).values({ ...tenant(), id, runId, channelId });
  return id;
};

export const recordStart = async (c: ToolRunCtx, name: string, input: unknown, effect: Effect, summary: string, untrusted: boolean) => {
  const workCardId = await openWorkCard(c.runId, c.run.channel.id);
  const [row] = await db()
    .insert(schema.toolCalls)
    .values({
      ...tenant(),
      id: c.callId,
      runId: c.runId,
      workCardId,
      turn: 0,
      name,
      summary,
      effect,
      input: input as object,
      status: "running",
      untrusted,
    })
    .onConflictDoUpdate({ target: schema.toolCalls.id, set: { status: "running" } })
    .returning();
  bus.publish({ type: "toolcall.updated", call: toToolCall(row!), channelId: c.run.channel.id, workCardId });
  await setPhase(c.runId, "tool", `Running ${name}`);
};

export const recordEnd = async (c: ToolRunCtx, status: "ok" | "error" | "denied" | "queued", output: unknown) => {
  const [row] = await db()
    .update(schema.toolCalls)
    .set({ status, output: display(output), endedAt: new Date() })
    .where(inWs(schema.toolCalls, eq(schema.toolCalls.id, c.callId)))
    .returning();
  if (row) bus.publish({ type: "toolcall.updated", call: toToolCall(row), channelId: c.run.channel.id, workCardId: row.workCardId });
  await setPhase(c.runId, "thinking", null);
};

const callIdOf = (key: string) => `tc_${sha256(key).slice(0, 24)}`;

type GateResult = { ok: true } | { ok: false; status: "denied" | "queued"; message: string };

/** Asks the user where the work is (with a pointer in Home), waits 2 minutes, then queues to the outbox. */
const runGate = async <I>(spec: ToolSpec<I>, input: I, c: ToolRunCtx): Promise<GateResult> => {
  const effect = typeof spec.effect === "function" ? await spec.effect(input) : spec.effect;
  const info = spec.gate ? await spec.gate(input, c) : {};
  const decided = await step.run("approval-check", async () => {
    const run = await getRunRow(c.runId);
    const grants = await db().select().from(schema.grants).where(inWs(schema.grants, eq(schema.grants.agentId, c.run.agent.id), eq(schema.grants.grantedByUserId, me())));
    const target = approvalTarget(spec.name, input, info);
    const recentOnce = target ? await countRecentOnce(c.run.agent.id, spec.name, target) : 0;
    const decision = decideApproval(
      {
        tool: spec.name,
        effect,
        movesMoney: !!info.movesMoney,
        autonomy: run?.autonomy ?? "ask_first",
        tainted: !!run?.tainted,
        agentId: c.run.agent.id,
        runId: c.runId,
        conversationId: c.run.conv.id,
        account: info.account ?? null,
        host: info.host ?? null,
        input,
        alwaysAsk: !!info.alwaysAsk,
        target,
        fromRoutine: !!c.run.data.routineId,
        recentOnce,
      },
      grants,
    );
    if (decision.action !== "ask") return { decision, approvalId: null, quiet: false };

    // Approvals wait where the top-level work is: for children, the parent's channel and conversation.
    let channelId = c.run.channel.id;
    let conversationId = c.run.conv.id;
    let runId = c.runId;
    if (c.run.data.parent) {
      const parent = await getRunRow(c.run.data.parent.runId);
      if (parent) {
        channelId = parent.channelId;
        conversationId = parent.conversationId;
        runId = parent.id;
      }
    }
    const settings = await getSettings();
    // A routine in quiet hours does not ping: its writes go straight to the outbox (§4.4).
    let quiet = false;
    if (c.run.data.routineId) {
      const [r] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, c.run.data.routineId)));
      quiet = inQuietHours(new Date(), settings.timezone, r?.quietHours ?? settings.quietHours) && !r?.urgent;
    }
    const label = c.run.data.parent ? `${(await agentName(c.run.data.parent.agentId)) ?? "Agent"}/${c.run.conv.label ?? c.run.agent.slug}` : c.run.agent.name;
    const id = newId("apr");
    const [row] = await db()
      .insert(schema.approvals)
      .values({
        ...tenant(),
        initiatorUserId: me(),
        id,
        runId,
        conversationId,
        channelId,
        askingAgentId: c.run.agent.id,
        askingLabel: label,
        tool: spec.name,
        effect,
        summary: spec.summary(input),
        reason: info.reason ?? decision.reason,
        input: input as object,
        account: info.account ?? null,
        host: info.host ?? null,
        allowedScopes: decision.allowedScopes,
        taintNote: decision.taintNote,
        target,
        suggestAlways: !!decision.suggestAlways,
        status: quiet ? "queued" : "pending",
      })
      .returning();
    if (!quiet) {
      const post = await createPost({
        channelId,
        kind: "needs_you",
        text: `${label} wants to run ${spec.name}: ${spec.summary(input)}`,
        authorAgentId: c.run.agent.id,
        needsYou: true,
        attachments: [{ type: "approval", approvalId: id }],
        runId: c.runId,
      });
      let pointer: string | null = null;
      const [home] = await db().select().from(schema.channels).where(mine(schema.channels, eq(schema.channels.kind, "home")));
      if (home && home.id !== channelId) {
        pointer = (
          await createPost({
            channelId: home.id,
            kind: "needs_you",
            text: `${label} is waiting for approval: ${spec.summary(input)}`,
            needsYou: true,
            attachments: [
              { type: "approval", approvalId: id },
              { type: "pointer", channelId, postId: post.id, label: "Go to" },
            ],
          })
        ).id;
      }
      await db().update(schema.approvals).set({ postId: post.id, homePointerPostId: pointer }).where(inWs(schema.approvals, eq(schema.approvals.id, id)));
      await updateRun(c.runId, { status: "waiting_approval", phase: "tool", phaseDetail: `Waiting for approval: ${spec.name}` });
      bus.publish({ type: "approval.updated", approval: toApproval(row!) });
      bus.publish({ type: "notify", kind: "approval", title: `${label} wants to run ${spec.name}`, body: spec.summary(input), channelId, refId: id });
      void publishAgent(c.run.agent.id);
      void publishChannel(channelId);
    }
    return { decision, approvalId: id, quiet };
  });

  if (decided.decision.action === "allow") return { ok: true };
  if (decided.decision.action === "refuse") return { ok: false, status: "denied", message: `Refused: ${decided.decision.reason}` };

  const approvalId = decided.approvalId!;
  const answer = decided.quiet
    ? null
    : await step.waitForEvent("approval-wait", {
        event: "innbot/approval.answered",
        timeout: APPROVAL_TIMEOUT,
        if: `async.data.approvalId == '${approvalId}'`,
      });

  return step.run("approval-resolve", async (): Promise<GateResult> => {
    await updateRun(c.runId, { status: "running", phaseDetail: null });
    const data = (answer as { data?: { decision?: string; note?: string | null } } | null)?.data;
    if (data?.decision === "approve") return { ok: true };
    if (data?.decision === "deny") {
      return { ok: false, status: "denied", message: `The user denied this.${data.note ? ` Note: ${data.note}` : ""} Don't retry it.` };
    }
    // Nobody answered in time (or quiet hours): queue the write, don't deny it.
    const [appr] = await db().select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.id, approvalId)));
    if (appr?.status === "approved") return { ok: true }; // answered just as the wait timed out
    if (appr?.status === "denied") return { ok: false, status: "denied", message: "The user denied this. Don't retry it." };
    // Only a still-pending approval goes to the outbox: an answer that lands right now wins.
    const [moved] = await db()
      .update(schema.approvals)
      .set({ status: "queued" })
      .where(inWs(schema.approvals, eq(schema.approvals.id, approvalId), inArray(schema.approvals.status, ["pending", "queued"])))
      .returning();
    if (!moved) {
      const [now] = await db().select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.id, approvalId)));
      if (now?.status === "approved") return { ok: true };
      return { ok: false, status: "denied", message: now?.status === "denied" ? "The user denied this. Don't retry it." : "This request expired. Don't retry it." };
    }
    const [item] = await db()
      .insert(schema.outbox)
      .values({
        ...tenant(),
        initiatorUserId: me(),
        id: newId("obx"),
        approvalId,
        runId: c.runId,
        agentId: c.run.agent.id,
        conversationId: appr?.conversationId ?? c.run.conv.id,
        channelId: appr?.channelId ?? c.run.channel.id,
        tool: spec.name,
        summary: spec.summary(input),
        input: input as object,
        expiresAt: new Date(Date.now() + OUTBOX_TTL_MS),
      })
      .returning();
    bus.publish({ type: "outbox.updated", item: toOutbox(item!) });
    if (appr) bus.publish({ type: "approval.updated", approval: toApproval({ ...appr, status: "queued" }) });
    return {
      ok: false,
      status: "queued",
      message: "Nobody answered in time, so this write is queued in the outbox for the user to approve later. Tell the user it is waiting, and carry on with anything that doesn't depend on it.",
    };
  });
};

/** One-time approvals the user gave this agent for this tool and target in the learning window. */
const countRecentOnce = async (agentId: string, tool: string, target: string) => {
  const a = schema.approvals;
  const [row] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(a)
    .where(
      inWs(
        a,
        and(eq(a.initiatorUserId, me()), eq(a.askingAgentId, agentId), eq(a.tool, tool), eq(a.target, target), eq(a.status, "approved"), eq(a.answeredScope, "once")),
        gt(a.createdAt, new Date(Date.now() - LEARN_WINDOW_MS)),
      ),
    );
  return row?.n ?? 0;
};

const agentName = async (id: string) => (await db().select().from(schema.agents).where(inWs(schema.agents, eq(schema.agents.id, id))))[0]?.name;

/** Builds a tool.step / tool.group from a spec, bound to this run. */
export const makeTool = <I>(spec: ToolSpec<I>, run: RunCtx) => {
  const ctxFor = (key: string): ToolRunCtx => ({ run, runId: run.data.runId, callId: callIdOf(key) });
  const effectOf = async (input: I) => (typeof spec.effect === "function" ? await spec.effect(input) : spec.effect);
  const untrusted = spec.untrusted ? (input: I) => spec.untrusted!(input) : undefined;
  if (spec.execute) {
    executors.set(spec.name, (input, c) => spec.execute!(input as I, c));
  }

  if (spec.execute || spec.group) {
    return tool.group({
      description: spec.description,
      input: (spec.inputSchema ?? spec.input) as unknown as z.ZodType<Record<string, unknown>>,
      ...(untrusted ? { untrusted: untrusted as (i: Record<string, unknown>) => string } : {}),
      run: async (rawInput: Record<string, unknown>, tctx) => {
        const input = rawInput as unknown as I;
        const c = ctxFor(tctx.idempotencyKey);
        const effect = await effectOf(input);
        await step.run("record-start", () => recordStart(c, spec.name, input, effect, spec.summary(input), !!spec.untrusted));
        try {
          if (spec.execute) {
            const g = await runGate(spec, input, c);
            if (!g.ok) {
              await step.run("record-end", () => recordEnd(c, g.status, g.message));
              return agent.toolError(g.message);
            }
            const out = spec.durableExecute?.(input)
              ? JSON.parse(JSON.stringify((await spec.execute!(input, c, { step })) ?? null))
              : await step.run("execute", async () => JSON.parse(JSON.stringify((await spec.execute!(input, c)) ?? null)));
            await step.run("record-end", () => recordEnd(c, "ok", out));
            return out;
          }
          const out = await spec.run!(input, c);
          await step.run("record-end", () => recordEnd(c, isToolError(out) ? "error" : "ok", out));
          return out;
        } catch (err) {
          await step.run("record-end-error", () => recordEnd(c, "error", String((err as Error)?.message ?? err)));
          throw err;
        }
      },
    });
  }

  return tool.step({
    description: spec.description,
    input: (spec.inputSchema ?? spec.input) as unknown as z.ZodType<Record<string, unknown>>,
    ...(untrusted ? { untrusted: untrusted as (i: Record<string, unknown>) => string } : {}),
    run: async (rawInput: Record<string, unknown>, tctx) => {
      const input = rawInput as unknown as I;
      const c = ctxFor(tctx.idempotencyKey);
      await recordStart(c, spec.name, input, await effectOf(input), spec.summary(input), !!spec.untrusted);
      try {
        const out = await spec.run!(input, c);
        await recordEnd(c, isToolError(out) ? "error" : "ok", out);
        return out;
      } catch (err) {
        await recordEnd(c, "error", String((err as Error)?.message ?? err));
        throw err;
      }
    },
  });
};

const isToolError = (v: unknown) => !!v && typeof v === "object" && ("~error" in (v as object));

export const toolError = (msg: string) => agent.toolError(msg);

/** Marks the run tainted from inside a tool (§2.7). */
export const taint = (c: ToolRunCtx) => taintRun(c.runId);
