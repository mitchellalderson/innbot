// Hand-offs and sub-agents (spec §2.4, §2.5): both start the same `worker` agent on a fresh thread
// with `worker.start(data, { thread }).result()` inside a tool.group. Reach only narrows.
import { step } from "inngest";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { minAutonomy, type Autonomy, type MessageEventData } from "@innbot/shared";
import { db, schema } from "../../db/client";
import { inWs, tenant } from "../../db/scope";
import { eventActor } from "../../lib/tenant";
import { bus } from "../../lib/bus";
import { newId, truncate } from "../../lib/ids";
import { createPost, updatePost } from "../../services/channels";
import { toBatch } from "../../services/map";
import { createConversation, createRun, getRunRow, setPhase, taintRun, updateRun } from "../../services/runs";
import { handTargets } from "../context";
import { toolError, type ToolSpec } from "./wrap";

export const REPORT_CAP = 8000;
/** All reports of one fan-out together, so a wide fan-out can't flood the caller's context. */
export const FANOUT_BUDGET = 24_000;
export const SUBAGENT_LIMITS = { concurrentPerParent: 4, perRun: 12, system: 8, stepLimit: 12, stepCeiling: 30, tokenBudget: 200_000, tokenCeiling: 600_000 };

type StartFn = (data: MessageEventData, opts: { thread: string }) => { result: (o?: { timeout?: string }) => Promise<unknown> };
let startWorker: StartFn | null = null;
/** Late-bound to avoid an import cycle with the agent definition. */
export const bindWorker = (fn: StartFn) => {
  startWorker = fn;
};

type ChildRunRow = { runId: string; conversationId: string; label: string; agentId: string; status: "queued" | "running" | "asking" | "waiting_approval" | "done" | "failed" | "stopped"; question: string | null; report: string | null };

const saveBatch = async (batchId: string, children: ChildRunRow[]) => {
  const [row] = await db().update(schema.subagentBatches).set({ children }).where(inWs(schema.subagentBatches, eq(schema.subagentBatches.id, batchId))).returning();
  if (row) bus.publish({ type: "batch.updated", batch: toBatch(row), channelId: row.channelId });
};

const capReport = (text: string, cap = REPORT_CAP) =>
  text.length <= cap ? text : `${text.slice(0, cap)}\n\n[Report cut at ${cap} characters; ${text.length - cap} more. Read the rest with read_report.]`;

/** Each child's share of the fan-out budget, never more than the per-report cap. */
export const reportShare = (children: number) => Math.min(REPORT_CAP, Math.floor(FANOUT_BUDGET / Math.max(1, children)));

/** Keeps the full report on the child's run, for read_report. */
const keepReport = (runId: string, text: string) => db().update(schema.runs).set({ report: text }).where(inWs(schema.runs, eq(schema.runs.id, runId)));

/**
 * What a caller is told when work it handed out didn't finish: who stopped it or what failed, what
 * it got done, and what to do next. A stop is the user's choice, so it isn't retried on its own;
 * a failure gets one different approach, or a plain explanation and a question.
 */
export const unfinishedNote = async (name: string, runId: string, how: "stopped" | "failed", error: string | null): Promise<string> => {
  const calls = await db()
    .select({ summary: schema.toolCalls.summary, status: schema.toolCalls.status })
    .from(schema.toolCalls)
    .where(eq(schema.toolCalls.runId, runId));
  const done = calls.filter((c) => c.status === "ok");
  const progress = done.length
    ? `Before that it had done ${done.length} step${done.length === 1 ? "" : "s"}, ending with: ${done.slice(-4).map((c) => c.summary).join("; ")}.`
    : "It hadn't finished any steps yet.";
  if (how === "stopped") {
    return `The user pressed Stop on ${name}'s work, so it ended early and there is no report. That was their choice, not an error. ${progress} Don't retry on your own. Tell the user briefly what was and wasn't done, and ask whether to try again, perhaps with a narrower brief.`;
  }
  return `${name} failed${error ? `: ${error.replace(/^Failed: /, "").slice(0, 300)}` : ""}. ${progress} Either try once with a different approach (a narrower brief, another agent, or doing it yourself), or tell the user plainly what went wrong and ask whether to try again. Don't repeat the same hand-off unchanged.`;
};

const childStatus = async (runId: string): Promise<ChildRunRow["status"]> => {
  const r = await getRunRow(runId);
  if (!r) return "failed";
  if (r.status === "stopped") return "stopped";
  if (r.status === "failed") return "failed";
  return "done";
};

// ---------- delegate ----------

export const delegate: ToolSpec<{ agent: string; brief: string }> = {
  name: "delegate",
  description:
    "Hand a task to another agent (by @slug) from your roster. It works with its own persona, tools and memory, and reports back to you. Brief it fully: it sees only the brief. One hand-off per task.",
  input: z.object({ agent: z.string().min(1), brief: z.string().min(1).max(12_000) }),
  effect: "read", // sub-agent coordination is a deliberate exception (§2.7)
  summary: (i) => `Hand to ${i.agent.startsWith("@") ? i.agent : `@${i.agent}`}: ${truncate(i.brief, 50)}`,
  group: true,
  run: async (input, c) => {
    if (c.run.data.parent) return toolError("Delegated work can't be handed on again.");
    const slug = input.agent.replace(/^@/, "").toLowerCase();
    const setup = await step.run("delegate-setup", async () => {
      const target = (await handTargets(c.run)).find((a) => a.slug === slug);
      if (!target) return { error: `You can't hand work to @${slug}. Pick someone from your roster.` } as const;
      const parent = await getRunRow(c.runId);
      // The delegate works in its own DM, so its notes and cards land there; the caller keeps the
      // hand-off card and the report. Approvals still wait where the top-level work is.
      const conv = await createConversation({ channelId: target.dmChannelId, agentId: target.id, kind: "delegate", parentRunId: c.runId, label: target.slug });
      const child = await createRun({
        conversationId: conv.id,
        channelId: target.dmChannelId,
        agentId: target.id,
        parentRunId: c.runId,
        depth: 1,
        origin: "delegate",
        tainted: !!parent?.tainted,
        parentCeiling: (parent?.autonomy ?? null) as Autonomy | null,
        routineId: parent?.routineId ?? null,
      });
      const batchId = newId("bat");
      const children: ChildRunRow[] = [{ runId: child.id, conversationId: conv.id, label: target.slug, agentId: target.id, status: "running", question: null, report: null }];
      const [batch] = await db().insert(schema.subagentBatches).values({ ...tenant(), id: batchId, parentRunId: c.runId, channelId: c.run.channel.id, kind: "delegate", children }).returning();
      bus.publish({ type: "batch.updated", batch: toBatch(batch!), channelId: c.run.channel.id });
      await createPost({ channelId: c.run.channel.id, kind: "system", text: `Handed to ${target.name}`, attachments: [{ type: "fanout", batchId }], runId: c.runId });
      // One pointer in the delegate's DM, updated in place (§2.4).
      const pointer = await createPost({
        channelId: target.dmChannelId,
        kind: "system",
        text: `Working for ${c.run.agent.name} · 1 task · 1 running`,
        attachments: [{ type: "delegation_pointer", batchId }, { type: "pointer", channelId: c.run.channel.id, label: "Go to" }],
      });
      await updateRun(c.runId, { status: "waiting_children" });
      await setPhase(c.runId, "waiting_agents", `Waiting on ${target.name}`);
      const data: MessageEventData = {
        actor: eventActor(),
        conversationId: conv.id,
        agentId: target.id,
        configVersion: target.configVersion,
        channelId: target.dmChannelId,
        runId: child.id,
        text: `${c.run.agent.name} handed you this task:\n\n${input.brief}`,
        postId: null,
        from: "agent",
        fromAgentId: c.run.agent.id,
        tainted: !!parent?.tainted,
        hops: c.run.data.hops,
        parent: {
          runId: c.runId,
          agentId: c.run.agent.id,
          autonomyCeiling: parent?.autonomy ?? "ask_first",
          toolAllowlist: null,
          readOnly: false,
          mayPost: false,
          stepLimit: SUBAGENT_LIMITS.stepCeiling,
          tokenBudget: SUBAGENT_LIMITS.tokenCeiling,
        },
        routineId: parent?.routineId ?? null,
      };
      await db().update(schema.conversations).set({ parent: data.parent }).where(inWs(schema.conversations, eq(schema.conversations.id, conv.id)));
      return { error: null, data, batchId, pointerId: pointer.id, children, name: target.name } as const;
    });
    if (setup.error !== null) return toolError(setup.error);

    let report = "";
    let failed: string | null = null;
    try {
      report = String((await startWorker!(setup.data, { thread: setup.data.conversationId }).result({ timeout: "2h" })) ?? "");
    } catch (err) {
      failed = String((err as Error)?.message ?? err);
    }

    return step.run("delegate-done", async () => {
      // A cancelled run makes result() throw; the user stopped it, so it's "stopped", not "failed".
      const recorded = await childStatus(setup.data.runId);
      const status = recorded === "stopped" ? "stopped" : failed ? "failed" : recorded;
      const child = await getRunRow(setup.data.runId);
      const full = report || (failed ? `Failed: ${failed}` : "");
      await keepReport(setup.data.runId, full);
      const capped = capReport(full);
      await saveBatch(setup.batchId, setup.children.map((ch) => ({ ...ch, status, report: capped })));
      await updatePost(setup.pointerId, { text: `Worked for ${c.run.agent.name} · 1 task · ${status === "done" ? "done" : status}` });
      await updateRun(c.runId, { status: "running" });
      await setPhase(c.runId, "thinking");
      // Taint travels with content: a tainted report taints the reader.
      if (child?.tainted) await taintRun(c.runId);
      if (status !== "done") {
        return toolError(await unfinishedNote(setup.name, setup.data.runId, status === "stopped" ? "stopped" : "failed", failed ?? child?.error ?? null));
      }
      return { agent: `@${slug}`, report: capped, untrustedContent: !!child?.tainted };
    });
  },
};

// ---------- spawn_subagents ----------

const SpawnInput = z.object({
  tasks: z.array(z.object({ label: z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/), brief: z.string().min(1).max(8000) })).min(1).max(SUBAGENT_LIMITS.perRun),
  readOnly: z.boolean().optional().describe("Children may only read"),
  tools: z.array(z.string()).optional().describe("Narrow children to these tool names"),
  stepLimit: z.number().int().min(1).max(SUBAGENT_LIMITS.stepCeiling).optional(),
  tokenBudget: z.number().int().min(1000).max(SUBAGENT_LIMITS.tokenCeiling).optional(),
  mayPost: z.boolean().optional().describe("Let children post to channels as agent/label"),
});

export const spawnSubagents: ToolSpec<z.infer<typeof SpawnInput>> = {
  name: "spawn_subagents",
  description:
    "Start sub-agents for independent pieces of a task. Each starts fresh with only its brief and returns a report (capped at 8,000 characters). Up to 4 run at once and 12 per run; extra ones queue. You can narrow them to read-only or a list of tools.",
  input: SpawnInput,
  effect: "read",
  summary: (i) => `Start ${i.tasks.length} sub-agent${i.tasks.length === 1 ? "" : "s"}: ${i.tasks.map((t) => t.label).join(", ")}`,
  group: true,
  run: async (input, c) => {
    if (c.run.data.parent) return toolError("Sub-agents can't start sub-agents.");
    const setup = await step.run("spawn-setup", async () => {
      const d = db();
      const batches = await d.select().from(schema.subagentBatches).where(inWs(schema.subagentBatches, eq(schema.subagentBatches.parentRunId, c.runId), eq(schema.subagentBatches.kind, "subagent")));
      const used = batches.reduce((n, b) => n + b.children.length, 0);
      if (used + input.tasks.length > SUBAGENT_LIMITS.perRun) {
        return { error: `That would be more than ${SUBAGENT_LIMITS.perRun} sub-agents in this run (${used} used).` } as const;
      }
      const parent = await getRunRow(c.runId);
      const ceiling = minAutonomy(parent?.autonomy, input.readOnly ? "read_only" : null);
      const allow = input.tools ? input.tools.filter((t) => c.run.config.toolScope.builtins.includes(t) || t.startsWith("connector")) : null;
      const children: ChildRunRow[] = [];
      const datas: MessageEventData[] = [];
      for (const t of input.tasks) {
        const conv = await createConversation({ channelId: c.run.channel.id, agentId: c.run.agent.id, kind: "subagent", parentRunId: c.runId, label: t.label });
        const run = await createRun({
          conversationId: conv.id,
          channelId: c.run.channel.id,
          agentId: c.run.agent.id,
          parentRunId: c.runId,
          depth: 1,
          origin: "subagent",
          tainted: !!parent?.tainted,
          parentCeiling: ceiling,
          routineId: parent?.routineId ?? null,
        });
        children.push({ runId: run.id, conversationId: conv.id, label: t.label, agentId: c.run.agent.id, status: "queued", question: null, report: null });
        datas.push({
          actor: eventActor(),
          conversationId: conv.id,
          agentId: c.run.agent.id,
          configVersion: c.run.data.configVersion,
          channelId: c.run.channel.id,
          runId: run.id,
          text: t.brief,
          postId: null,
          from: "agent",
          fromAgentId: c.run.agent.id,
          tainted: !!parent?.tainted,
          hops: c.run.data.hops,
          parent: {
            runId: c.runId,
            agentId: c.run.agent.id,
            autonomyCeiling: ceiling,
            toolAllowlist: allow,
            readOnly: !!input.readOnly,
            mayPost: !!input.mayPost,
            stepLimit: input.stepLimit ?? SUBAGENT_LIMITS.stepLimit,
            tokenBudget: input.tokenBudget ?? SUBAGENT_LIMITS.tokenBudget,
          },
          routineId: parent?.routineId ?? null,
        });
        await d.update(schema.conversations).set({ parent: datas[datas.length - 1]!.parent }).where(inWs(schema.conversations, eq(schema.conversations.id, conv.id)));
      }
      const batchId = newId("bat");
      const [batch] = await d.insert(schema.subagentBatches).values({ ...tenant(), id: batchId, parentRunId: c.runId, channelId: c.run.channel.id, kind: "subagent", children }).returning();
      bus.publish({ type: "batch.updated", batch: toBatch(batch!), channelId: c.run.channel.id });
      await createPost({ channelId: c.run.channel.id, kind: "system", text: `Started ${children.length} sub-agent${children.length === 1 ? "" : "s"}`, attachments: [{ type: "fanout", batchId }], runId: c.runId });
      await updateRun(c.runId, { status: "waiting_children" });
      // System-wide cap: extra children queue (run in smaller waves).
      const [{ n: running } = { n: 0 }] = await d
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.runs)
        .where(inWs(schema.runs, eq(schema.runs.origin, "subagent"), inArray(schema.runs.status, ["running"])));
      const wave = Math.max(1, Math.min(SUBAGENT_LIMITS.concurrentPerParent, SUBAGENT_LIMITS.system - running));
      return { error: null, batchId, children, datas, wave } as const;
    });
    if (setup.error !== null) return toolError(setup.error);

    // Step results are memoized; mutate only through what the steps return, so replays agree.
    let children: ChildRunRow[] = [...setup.children];
    for (let i = 0; i < setup.datas.length; i += setup.wave) {
      const wave = setup.datas.slice(i, i + setup.wave);
      const before = children;
      children = (await step.run(`spawn-wave-${i}`, async () => {
        const next = before.map((x, k) => (k >= i && k < i + wave.length ? { ...x, status: "running" as const } : x));
        await saveBatch(setup.batchId, next);
        const done = next.filter((x) => x.status === "done" || x.status === "failed").length;
        await setPhase(c.runId, "waiting_agents", `Waiting on ${next.length} agents · ${done} done`);
        return next;
      })) as ChildRunRow[];
      const results = await Promise.all(
        wave.map((data) =>
          startWorker!(data, { thread: data.conversationId })
            .result({ timeout: "2h" })
            .then((r) => ({ ok: true as const, text: String(r ?? "") }))
            .catch((e: unknown) => ({ ok: false as const, text: String((e as Error)?.message ?? e) })),
        ),
      );
      const running = children;
      children = (await step.run(`spawn-wave-${i}-done`, async () => {
        const next = [...running];
        for (let j = 0; j < wave.length; j++) {
          const r = results[j]!;
          const recorded = await childStatus(wave[j]!.runId);
          const status = recorded === "stopped" ? "stopped" : r.ok ? recorded : "failed";
          const full = r.ok ? r.text : `Failed: ${r.text}`;
          await keepReport(wave[j]!.runId, full);
          next[i + j] = { ...next[i + j]!, status, report: capReport(full, reportShare(next.length)) };
        }
        await saveBatch(setup.batchId, next);
        return next;
      })) as ChildRunRow[];
    }

    const final = children;
    return step.run("spawn-done", async () => {
      const children = final;
      await updateRun(c.runId, { status: "running" });
      await setPhase(c.runId, "thinking");
      const rows = await db().select().from(schema.runs).where(inWs(schema.runs, inArray(schema.runs.id, children.map((x) => x.runId))));
      if (rows.some((r) => r.tainted)) await taintRun(c.runId);
      const out = [];
      for (const x of children) {
        const unfinished = x.status === "stopped" || x.status === "failed";
        out.push({
          label: x.label,
          status: x.status,
          report: unfinished ? await unfinishedNote(x.label, x.runId, x.status === "stopped" ? "stopped" : "failed", rows.find((r) => r.id === x.runId)?.error ?? x.report) : x.report,
          untrustedContent: !!rows.find((r) => r.id === x.runId)?.tainted,
        });
      }
      return out;
    });
  },
};

// ---------- read_report ----------

/** The rest of a report that was cut: only reports of this run's own sub-agents and delegates. */
export const readReport: ToolSpec<{ label: string; from?: number }> = {
  name: "read_report",
  description:
    "Read more of a sub-agent's or delegate's report that was cut short. Give its label (the sub-agent label, or the agent's slug for a hand-off) and where to continue from, in characters.",
  input: z.object({ label: z.string().min(1), from: z.number().int().min(0).optional() }),
  effect: "read",
  summary: (i) => `Read report of ${i.label}${i.from ? ` from ${i.from}` : ""}`,
  run: async (input, c) => {
    const label = input.label.replace(/^@/, "").toLowerCase();
    const kids = await db()
      .select({ id: schema.runs.id, report: schema.runs.report, tainted: schema.runs.tainted, conversationId: schema.runs.conversationId })
      .from(schema.runs)
      .where(inWs(schema.runs, eq(schema.runs.parentRunId, c.runId)));
    const convs = kids.length
      ? await db().select({ id: schema.conversations.id, label: schema.conversations.label }).from(schema.conversations).where(inWs(schema.conversations, inArray(schema.conversations.id, kids.map((k) => k.conversationId))))
      : [];
    const hit = kids.find((k) => convs.find((cv) => cv.id === k.conversationId)?.label?.toLowerCase() === label);
    if (!hit?.report) return toolError(`No report from ${input.label} in this task.`);
    if (hit.tainted) await taintRun(c.runId);
    const from = input.from ?? 0;
    const to = Math.min(hit.report.length, from + REPORT_CAP);
    return { text: hit.report.slice(from, to), from, to, total: hit.report.length, more: to < hit.report.length };
  },
};
