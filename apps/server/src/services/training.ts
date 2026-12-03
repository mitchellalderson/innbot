// Training data (TRAINING_CAPTURE=1): every successful model call is kept as the prompt the model saw
// and the reply it gave, in OpenAI chat format, so a smaller model can be fine-tuned (LoRA) to do
// innbot's work. Two choke points feed it: the agent loop's model (withCapture) and oneShot().
//
// What a row holds is exactly the request: the system prompt (with the briefing, when the model
// placed it itself), the history, the tool schemas, the tool choice. Native files become a
// "[file: name]" placeholder; a text-only adapter can't learn from their bytes anyway.
//
// Capture never fails a call: a write error is logged and the reply goes on.
import { createHash } from "node:crypto";
import { eq, gte, inArray } from "drizzle-orm";
import { agentModel, type AgentModel, type AgentModelRequest, type AgentModelResponse } from "inngest/experimental/agents";
import { db, schema } from "../db/client";
import type { TrainingMessage, TrainingTool } from "../db/schema";
import { inWs, tenant } from "../db/scope";
import { env } from "../env";
import { newId } from "../lib/ids";
import { me } from "../lib/tenant";

export type { TrainingMessage, TrainingTool };
export type CaptureKind = "agent_turn" | "compaction" | "one_shot";

// ---------- Normalising to chat format ----------

type Block = Record<string, unknown> & { type?: unknown };

const blockText = (b: Block): string => {
  if (b.type === "text" && typeof b.text === "string") return b.text;
  const name = typeof b.name === "string" ? b.name : typeof b.filename === "string" ? b.filename : null;
  return `[${String(b.type ?? "content")}${name ? `: ${name}` : ""}]`;
};

const userText = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => blockText(b as Block)).join("\n") : JSON.stringify(content);

const asText = (content: unknown): string | null => {
  if (content == null) return null;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b) => (b as Block).type === "text").map((b) => String((b as Block).text)).join("") || null;
  return JSON.stringify(content);
};

/**
 * An assistant message's content as the loop keeps it: Anthropic content blocks, an OpenAI
 * chat message object, or a plain string.
 */
export const assistantMessage = (content: unknown): TrainingMessage => {
  if (typeof content === "string") return { role: "assistant", content };
  if (Array.isArray(content)) {
    const blocks = content as Block[];
    const text = blocks.filter((b) => b.type === "text").map((b) => String(b.text)).join("");
    const calls = blocks
      .filter((b) => b.type === "tool_use")
      .map((b) => ({ id: String(b.id), type: "function" as const, function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) } }));
    const reasoning = blocks.filter((b) => b.type === "thinking" && typeof b.thinking === "string").map((b) => String(b.thinking)).join("\n\n");
    return { role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}), ...(reasoning ? { reasoning } : {}) };
  }
  const o = (content ?? {}) as { content?: unknown; tool_calls?: { id: string; function: { name: string; arguments: string } }[]; reasoning?: unknown };
  const calls = (o.tool_calls ?? []).map((c) => ({ id: c.id, type: "function" as const, function: { name: c.function.name, arguments: c.function.arguments || "{}" } }));
  return {
    role: "assistant",
    content: asText(o.content),
    ...(calls.length ? { tool_calls: calls } : {}),
    ...(typeof o.reasoning === "string" && o.reasoning ? { reasoning: o.reasoning } : {}),
  };
};

/** The system prompt the model saw: the briefing goes after it unless the model placed it itself. */
const systemOf = (request: AgentModelRequest): string =>
  [request.system ?? "", request.briefing?.runtime ?? "", request.briefing?.situation ?? ""].filter((s) => s.trim()).join("\n\n");

/** A model request as chat messages, system first. */
export const requestMessages = (request: AgentModelRequest): TrainingMessage[] => {
  const system = systemOf(request);
  const out: TrainingMessage[] = system ? [{ role: "system", content: system }] : [];
  for (const m of request.messages) {
    if (m.role === "user") out.push({ role: "user", content: userText(m.content) });
    else if (m.role === "assistant") out.push(assistantMessage(m.content));
    else for (const r of m.results) out.push({ role: "tool", tool_call_id: r.toolCallId, content: typeof r.content === "string" ? r.content : JSON.stringify(r.content) });
  }
  return out;
};

export const requestTools = (request: AgentModelRequest): TrainingTool[] =>
  request.tools.map((t) => ({ type: "function", function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.input_schema } }));

const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

/** A short, stable name for a one-shot task from its instructions, when the caller gave none. */
export const taskFromSystem = (system: string) =>
  system
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join("-") || "one-shot";

// ---------- Recording ----------

interface Row {
  kind: CaptureKind;
  task?: string | null;
  agentId?: string | null;
  conversationId?: string | null;
  turn?: number | null;
  teacher: string;
  messages: TrainingMessage[];
  tools: TrainingTool[];
  toolChoice?: unknown;
  reply: TrainingMessage;
  usage?: { input: number; output: number } | null;
}

const save = async (row: Row) => {
  const d = db();
  let runId: string | null = null;
  if (row.conversationId) {
    const [conv] = await d
      .select({ runId: schema.conversations.activeRunId })
      .from(schema.conversations)
      .where(inWs(schema.conversations, eq(schema.conversations.id, row.conversationId)));
    runId = conv?.runId ?? null;
  }
  await d
    .insert(schema.trainingExamples)
    .values({
      ...tenant(),
      id: newId("tx"),
      userId: me(),
      kind: row.kind,
      task: row.task ?? null,
      agentId: row.agentId ?? null,
      conversationId: row.conversationId ?? null,
      runId,
      turn: row.turn ?? null,
      teacher: row.teacher,
      hash: hashOf([row.messages, row.tools, row.reply]),
      messages: row.messages,
      tools: row.tools,
      toolChoice: row.toolChoice ?? null,
      reply: row.reply,
      usage: row.usage ?? null,
    })
    .onConflictDoNothing();
};

const quietly = (p: Promise<unknown>) => p.catch((err) => console.warn(`[training] not recorded: ${String((err as Error)?.message ?? err).slice(0, 200)}`));

export interface CaptureMeta {
  kind: "agent_turn" | "compaction";
  /** The model spec asked for, used when the reply doesn't say which model answered. */
  spec: string;
  agentId?: string;
  conversationId?: string;
}

/** Records one agent model call. Exported for tests; use withCapture. */
export const recordCall = (meta: CaptureMeta, request: AgentModelRequest, res: AgentModelResponse) => {
  const answered = (res.details as { model?: unknown } | undefined)?.model;
  return save({
    kind: meta.kind,
    agentId: meta.agentId,
    conversationId: meta.conversationId,
    turn: request.turn,
    teacher: typeof answered === "string" ? answered : res.model ?? meta.spec,
    messages: requestMessages(request),
    tools: requestTools(request),
    toolChoice: request.toolChoice ?? null,
    reply: assistantMessage(res.message.content),
    usage: res.usage ? { input: res.usage.input, output: res.usage.output } : null,
  });
};

/** The model, recording each successful call when capture is on. The model itself is unchanged. */
export const withCapture = (model: AgentModel, meta: CaptureMeta): AgentModel => {
  if (!env.trainingCapture) return model;
  const m = agentModel(async (request: AgentModelRequest) => {
    const res = await model(request);
    await quietly(recordCall(meta, request, res));
    return res;
  });
  return Object.assign(m, { contextWindow: model.contextWindow, placesBriefing: model.placesBriefing });
};

/**
 * Records a typed one-shot as a self-hosted model would be asked it: `system` already carries the
 * JSON Schema (oneShotSystem), and the answer is the JSON object.
 */
export const recordOneShot = async (o: { task?: string; rawSystem: string; system: string; prompt: string; answer: unknown; teacher: string }) => {
  if (!env.trainingCapture) return;
  await quietly(
    save({
      kind: "one_shot",
      task: o.task ?? taskFromSystem(o.rawSystem),
      teacher: o.teacher,
      messages: [
        { role: "system", content: o.system },
        { role: "user", content: o.prompt },
      ],
      tools: [],
      reply: { role: "assistant", content: JSON.stringify(o.answer) },
    }),
  );
};

// ---------- Export ----------

export interface ExportOptions {
  kinds?: CaptureKind[];
  since?: Date;
  /** Keep examples from failed or stopped runs (default: only runs that completed, plus one-shots). */
  includeFailed?: boolean;
  /** Keep examples from runs that read untrusted content (default: drop them). */
  includeTainted?: boolean;
  /** Keep the teacher's reasoning as a `reasoning` field on assistant messages. */
  reasoning?: boolean;
  /** One example per run where later calls extend earlier ones; train on every assistant turn. */
  collapse?: boolean;
  /** Add a `meta` object (kind, task, teacher, run) to each line. Some trainers reject extra keys. */
  meta?: boolean;
}

export interface ExportRow {
  id: string;
  kind: CaptureKind;
  task: string | null;
  runId: string | null;
  teacher: string;
  messages: TrainingMessage[];
  tools: TrainingTool[];
  reply: TrainingMessage;
}

const sameMessage = (a: TrainingMessage, b: TrainingMessage) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Drops each agent call whose whole conversation (prompt and reply) is the start of a later call in
 * the same run: the later one holds it, and a trainer that learns every assistant turn learns it
 * there. Compaction rewrites history, so a run can still give more than one example.
 */
export const collapseRuns = (rows: ExportRow[]): ExportRow[] => {
  const byRun = new Map<string, ExportRow[]>();
  for (const r of rows) if (r.runId && r.kind === "agent_turn") byRun.set(r.runId, [...(byRun.get(r.runId) ?? []), r]);
  const dropped = new Set<string>();
  for (const group of byRun.values()) {
    for (const r of group) {
      const full = [...r.messages, r.reply];
      const covered = group.some(
        (o) => o !== r && o.messages.length >= full.length && full.every((m, i) => sameMessage(m, o.messages[i]!)),
      );
      if (covered) dropped.add(r.id);
    }
  }
  return rows.filter((r) => !dropped.has(r.id));
};

/** One JSONL line: `{ messages, tools? }`, the chat format Unsloth, Axolotl, TRL and hosted fine-tunes read. */
export const toJsonl = (r: ExportRow, opts: Pick<ExportOptions, "reasoning" | "meta"> = {}) => {
  const strip = (m: TrainingMessage): TrainingMessage => {
    if (opts.reasoning || !m.reasoning) return m;
    const { reasoning: _r, ...rest } = m;
    return rest;
  };
  return JSON.stringify({
    messages: [...r.messages, r.reply].map(strip),
    ...(r.tools.length ? { tools: r.tools } : {}),
    ...(opts.meta ? { meta: { id: r.id, kind: r.kind, task: r.task, teacher: r.teacher, runId: r.runId } } : {}),
  });
};

/** This workspace's examples that pass the filters, oldest first. */
export const exportExamples = async (opts: ExportOptions = {}): Promise<ExportRow[]> => {
  const t = schema.trainingExamples;
  const rows = await db()
    .select()
    .from(t)
    .where(inWs(t, opts.kinds?.length ? inArray(t.kind, opts.kinds) : undefined, opts.since ? gte(t.createdAt, opts.since) : undefined))
    .orderBy(t.id);
  const runIds = [...new Set(rows.flatMap((r) => (r.runId ? [r.runId] : [])))];
  const runs = runIds.length
    ? await db().select({ id: schema.runs.id, status: schema.runs.status, tainted: schema.runs.tainted }).from(schema.runs).where(inWs(schema.runs, inArray(schema.runs.id, runIds)))
    : [];
  const runById = new Map(runs.map((r) => [r.id, r]));
  const kept = rows.filter((r) => {
    if (!r.runId) return r.kind === "one_shot" || !!opts.includeFailed;
    const run = runById.get(r.runId);
    if (!run) return !!opts.includeFailed;
    if (!opts.includeTainted && run.tainted) return false;
    return opts.includeFailed || run.status === "completed";
  });
  const out: ExportRow[] = kept.map((r) => ({ id: r.id, kind: r.kind, task: r.task, runId: r.runId, teacher: r.teacher, messages: r.messages, tools: r.tools, reply: r.reply }));
  return opts.collapse ? collapseRuns(out) : out;
};

/** How much has been captured, by kind and task (for the export endpoint's summary). */
export const captureSummary = async () => {
  const rows = await db()
    .select({ kind: schema.trainingExamples.kind, task: schema.trainingExamples.task })
    .from(schema.trainingExamples)
    .where(inWs(schema.trainingExamples));
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const k = r.kind === "one_shot" ? `one_shot:${r.task}` : r.kind;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return { capturing: env.trainingCapture, total: rows.length, counts };
};
