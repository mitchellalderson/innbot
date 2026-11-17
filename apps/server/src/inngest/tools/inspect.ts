// inspect_work: an agent looks at its own work when the user asks what it did, why something took
// long, or why a hand-off failed — instead of guessing. Read-only. Our records hold the detail
// (steps, timings, errors, children, models, spend); Inngest's API adds the run's own status.
// Scope: an agent's own runs and the work it handed out; the Chief of Staff can see any agent's
// runs in the workspace.
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/client";
import { inWs } from "../../db/scope";
import { truncate } from "../../lib/ids";
import { toolError, type ToolSpec, type ToolRunCtx } from "./wrap";

type RunRow = typeof schema.runs.$inferSelect;

const secs = (a: Date | null, b: Date | null) => (a && b ? Math.round((b.getTime() - a.getTime()) / 100) / 10 : null);

/** Inngest's view of a run (status and timing), or null if it can't be read. */
const inngestStatus = async (inngestRunId: string | null): Promise<string | null> => {
  if (!inngestRunId) return null;
  try {
    const { inngest } = await import("../client");
    const api = (inngest as unknown as { inngestApi?: { req: (url: string) => Promise<{ ok: boolean; value?: Response }> } }).inngestApi;
    const res = await Promise.race([api?.req(`/v1/runs/${encodeURIComponent(inngestRunId)}`), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    if (!res || !res.ok || !res.value?.ok) return null;
    const body = (await res.value.json()) as { data?: { status?: string } };
    return body.data?.status ?? null;
  } catch {
    return null;
  }
};

const mayInspect = async (c: ToolRunCtx, run: RunRow) => {
  if (c.run.agent.isDefault || run.agentId === c.run.agent.id) return true;
  if (!run.parentRunId) return false;
  const [parent] = await db().select({ agentId: schema.runs.agentId }).from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, run.parentRunId)));
  return parent?.agentId === c.run.agent.id;
};

const describe = async (run: RunRow, detail: boolean) => {
  const d = db();
  const agents = await d.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(inWs(schema.agents));
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? "an agent";
  const calls = await d.select().from(schema.toolCalls).where(eq(schema.toolCalls.runId, run.id));
  calls.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const children = await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.parentRunId, run.id)));
  const approvals = await d
    .select({ tool: schema.approvals.tool, status: schema.approvals.status, summary: schema.approvals.summary })
    .from(schema.approvals)
    .where(inWs(schema.approvals, eq(schema.approvals.runId, run.id)));
  const step = (c: (typeof calls)[number]) => ({
    tool: c.name,
    what: truncate(c.summary, 120),
    status: c.status,
    seconds: secs(c.startedAt, c.endedAt),
    ...(c.status === "error" && c.output ? { error: truncate(String(c.output).replace(/\s+/g, " "), 240) } : {}),
  });
  const slowest = [...calls].filter((c) => c.endedAt).sort((a, b) => (secs(b.startedAt, b.endedAt) ?? 0) - (secs(a.startedAt, a.endedAt) ?? 0)).slice(0, 3);
  return {
    run: run.id,
    agent: name(run.agentId),
    startedBy: run.origin,
    status: run.status,
    phase: run.status === "running" ? run.phaseDetail ?? run.phase : undefined,
    started: run.startedAt.toISOString(),
    ended: run.endedAt?.toISOString() ?? null,
    seconds: secs(run.startedAt, run.endedAt ?? new Date()),
    error: run.error ?? undefined,
    inngestStatus: detail ? await inngestStatus(run.inngestRunId) : undefined,
    models: run.modelsUsed.length ? run.modelsUsed.map((m) => (m.reason ? `${m.model} (fallback: ${truncate(m.reason, 80)})` : m.model)) : undefined,
    usage: { tokensIn: run.usage.inputTokens, tokensOut: run.usage.outputTokens, cachedIn: run.usage.cacheRead, usd: Math.round(run.usage.usd * 10000) / 10000 },
    stepCount: calls.length,
    failedSteps: calls.filter((c) => c.status === "error").length,
    ...(detail
      ? {
          steps: calls.slice(-30).map(step),
          ...(calls.length > 30 ? { earlierSteps: calls.length - 30 } : {}),
          slowestSteps: slowest.map(step),
          handedOut: children.map((ch) => ({
            run: ch.id,
            agent: name(ch.agentId),
            status: ch.status,
            seconds: secs(ch.startedAt, ch.endedAt ?? new Date()),
            error: ch.error ?? undefined,
          })),
          approvals: approvals.length ? approvals : undefined,
        }
      : {}),
  };
};

const InspectInput = z.object({
  which: z
    .enum(["current", "last", "recent"])
    .default("last")
    .describe("current: this run so far; last: your latest finished run; recent: a short list of your latest runs"),
  run: z.string().optional().describe("A specific run id, e.g. from handedOut, to look at that one"),
  agent: z.string().optional().describe("@slug of another agent (Chief of Staff only)"),
  limit: z.number().int().min(1).max(10).optional().describe("For recent: how many (default 5)"),
});

export const inspectWork: ToolSpec<z.infer<typeof InspectInput>> = {
  name: "inspect_work",
  description:
    "Look at your own work: what a run did step by step, how long each step took, what failed and why, what you handed out and how that went, models and spend. Use it when the user asks what you did, why something was slow or failed, or what happened to a hand-off, instead of guessing.",
  input: InspectInput,
  effect: "read",
  summary: (i) => `Inspect ${i.run ? `run ${i.run.slice(-8)}` : i.which}${i.agent ? ` of ${i.agent}` : ""}`,
  run: async (input, c) => {
    const d = db();
    let agentId = c.run.agent.id;
    if (input.agent) {
      if (!c.run.agent.isDefault) return toolError("Only the Chief of Staff can look at another agent's work. Use run ids from your own hand-offs.");
      const [a] = await d.select({ id: schema.agents.id }).from(schema.agents).where(inWs(schema.agents, eq(schema.agents.slug, input.agent.replace(/^@/, "").toLowerCase())));
      if (!a) return toolError(`No agent ${input.agent}.`);
      agentId = a.id;
    }
    if (input.run) {
      const [run] = await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, input.run)));
      if (!run || !(await mayInspect(c, run))) return toolError("No run you can see with that id.");
      return describe(run, true);
    }
    if (input.which === "current") {
      const [run] = await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.id, c.runId)));
      return run ? describe(run, true) : toolError("This run isn't recorded yet.");
    }
    const finished = ["completed", "failed", "stopped", "interrupted"];
    const rows = await d
      .select()
      .from(schema.runs)
      .where(inWs(schema.runs, eq(schema.runs.agentId, agentId), ne(schema.runs.id, c.runId), ...(input.which === "last" ? [inArray(schema.runs.status, finished)] : [])))
      .orderBy(desc(schema.runs.startedAt))
      .limit(input.which === "recent" ? input.limit ?? 5 : 1);
    if (!rows.length) return { note: "No earlier runs." };
    if (input.which === "last") return describe(rows[0]!, true);
    return { runs: await Promise.all(rows.map((r) => describe(r, false))), note: "Pass run: <id> for the steps of one." };
  },
};
