// Streaming for OpenAI-compatible chat.completions: parses the SSE body, accumulates text, reasoning
// and tool-call deltas into the same AgentModelResponse as a non-streamed call, and reports the
// text so far to a sink while it is written.
import type { AgentModelResponse } from "inngest/experimental/agents";

/** Receives the full text so far for the current model call (not chunks). */
export interface StreamSink {
  text(full: string): void;
  reasoning(full: string): void;
  /** Called once when the call ends, so a throttled sink can send what it held back. */
  flush(): void;
}

/** Resolved per model call: null when nothing should be streamed (no run, a child conversation). */
export type SinkFactory = () => Promise<StreamSink | null>;

/** Throttles a sink to about one update per `everyMs` for each kind; flush() sends the latest. */
export const throttledSink = (send: (kind: "text" | "reasoning", full: string) => void, everyMs = 100, now = () => Date.now()): StreamSink => {
  const last = { text: 0, reasoning: 0 };
  const sent = { text: "", reasoning: "" };
  const latest = { text: "", reasoning: "" };
  const push = (kind: "text" | "reasoning", full: string, force = false) => {
    latest[kind] = full;
    if (full === sent[kind]) return;
    const t = now();
    if (!force && t - last[kind] < everyMs) return;
    last[kind] = t;
    sent[kind] = full;
    send(kind, full);
  };
  return {
    text: (full) => push("text", full),
    reasoning: (full) => push("reasoning", full),
    flush: () => {
      push("reasoning", latest.reasoning, true);
      push("text", latest.text, true);
    },
  };
};

export interface OaUsage {
  prompt_tokens: number;
  completion_tokens: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
}

export const toUsage = (u: OaUsage | undefined | null): AgentModelResponse["usage"] =>
  u
    ? {
        input: u.prompt_tokens,
        output: u.completion_tokens,
        ...(typeof u.cost === "number" ? { usd: u.cost } : {}),
        ...(u.prompt_tokens_details?.cached_tokens ? { cacheRead: u.prompt_tokens_details.cached_tokens } : {}),
        ...(u.prompt_tokens_details?.cache_write_tokens ? { cacheWrite: u.prompt_tokens_details.cache_write_tokens } : {}),
      }
    : undefined;

export const parseArgs = (raw: string): unknown => {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return { _raw: raw };
  }
};

interface Chunk {
  model?: string;
  choices?: {
    index?: number;
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_details?: Record<string, unknown>[];
      tool_calls?: { index: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: OaUsage | null;
  error?: { message?: string; code?: number | string };
}

/** Yields each `data:` payload of an SSE body. Comments (": OPENROUTER PROCESSING") are skipped. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = "";
  let data: string[] = [];
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (line === "") {
        if (data.length) yield data.join("\n");
        data = [];
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (done) break;
  }
  if (buf.startsWith("data:")) data.push(buf.slice(5).replace(/^ /, ""));
  if (data.length) yield data.join("\n");
}

/**
 * Reads a streamed chat.completions response into an AgentModelResponse. Tool-call arguments arrive
 * in pieces keyed by index; usage (with OpenRouter's `cost`) arrives on the last chunk.
 */
export const readChatStream = async (res: Response, model: string, sink?: StreamSink | null): Promise<AgentModelResponse> => {
  if (!res.body) throw new Error(`${model} returned no body`);
  let text = "";
  let reasoning = "";
  // How long the model thought: from its first reasoning token to its first answer or tool token.
  let thinkStart = 0;
  let thinkEnd = 0;
  const details: Record<string, unknown>[] = [];
  const calls: { id: string; name: string; args: string }[] = [];
  let finish = "stop";
  let usage: OaUsage | undefined;
  let answeredBy = model;
  try {
    for await (const payload of sseData(res.body)) {
      if (payload === "[DONE]") break;
      let chunk: Chunk;
      try {
        chunk = JSON.parse(payload) as Chunk;
      } catch {
        continue;
      }
      if (chunk.error) throw Object.assign(new Error(`${model} stream error: ${chunk.error.message ?? "unknown"}`), { status: typeof chunk.error.code === "number" ? chunk.error.code : 502 });
      if (chunk.model) answeredBy = chunk.model;
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const d = choice.delta;
      if (!d) continue;
      if (d.reasoning) {
        if (!thinkStart) thinkStart = Date.now();
        reasoning += d.reasoning;
        sink?.reasoning(reasoning);
      }
      if (thinkStart && !thinkEnd && (d.content || d.tool_calls?.length)) thinkEnd = Date.now();
      for (const r of d.reasoning_details ?? []) {
        // Pieces of one reasoning block share an index: join their text, keep the latest of the rest.
        const prev = details.find((x) => x.index === r.index && r.index !== undefined);
        if (!prev) details.push({ ...r });
        else {
          for (const [k, v] of Object.entries(r)) {
            if ((k === "text" || k === "summary" || k === "data") && typeof v === "string") prev[k] = String(prev[k] ?? "") + v;
            else if (v !== null && v !== undefined) prev[k] = v;
          }
        }
      }
      if (d.content) {
        text += d.content;
        sink?.text(text);
      }
      for (const tc of d.tool_calls ?? []) {
        const c = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
  } finally {
    sink?.flush();
  }
  const done = calls.filter(Boolean);
  const message: Record<string, unknown> = { role: "assistant", content: text || null };
  if (done.length) message.tool_calls = done.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } }));
  if (reasoning) message.reasoning = reasoning;
  if (details.length) message.reasoning_details = details;
  return {
    message: { role: "assistant", content: message } as AgentModelResponse["message"],
    text: text || undefined,
    toolCalls: done.map((c) => ({ id: c.id, name: c.name, input: parseArgs(c.args) })),
    usage: toUsage(usage),
    model: answeredBy,
    details: {
      finishReason: finish,
      model: answeredBy,
      // Kept on the reply so "Thought for Ns" can be expanded later, on any device.
      ...(reasoning ? { reasoning: reasoning.slice(0, MAX_KEPT_REASONING), reasoningMs: (thinkEnd || Date.now()) - thinkStart } : {}),
    },
  };
};

const MAX_KEPT_REASONING = 20_000;
