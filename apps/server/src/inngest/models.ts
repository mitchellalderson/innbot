// Model adapters (spec §5.3): anthropic() from the SDK, an OpenAI-compatible agentModel() adapter,
// and a fallback chain. Model strings are "provider:model", e.g. "anthropic:claude-sonnet-5-5".
import Anthropic from "@anthropic-ai/sdk";
import { NonRetriableError } from "inngest";
import {
  agentModel,
  anthropic,
  type AgentModel,
  type AgentModelRequest,
  type AgentModelResponse,
} from "inngest/experimental/agents";
import { toJSONSchema as zodJsonSchema, type z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { env } from "../env";
import { readSecret } from "../services/secrets";
import { parseArgs, readChatStream, toUsage, type OaUsage, type SinkFactory, type StreamSink } from "./chatStream";

export const CHEAP_ANTHROPIC = "claude-haiku-5-5";

// ---------- OpenRouter ----------
export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT = "openrouter:anthropic/claude-sonnet-5.5";
export const OPENROUTER_CHEAP = "anthropic/claude-haiku-5.5";
const OPENROUTER_HEADERS = { "X-Title": "innbot" };

/**
 * Maps a direct-provider model to its OpenRouter id, so agents saved with "anthropic:claude-sonnet-5-5"
 * keep working through OpenRouter when there is no direct key. Null when there is no known mapping.
 */
export const toOpenRouterId = (prefix: string, model: string): string | null => {
  if (prefix === "anthropic") return `anthropic/${model.replace(/-(\d+)-(\d+)$/, "-$1.$2")}`;
  if (prefix === "openai") return `openai/${model}`;
  if (prefix === "google") return `google/${model}`;
  return null;
};

export interface ResolvedProvider {
  kind: "anthropic" | "openai" | "openai_compatible" | "openrouter";
  apiKey: string;
  baseUrl: string | null;
}

/** Finds the key for a provider prefix: env first, then a saved provider. */
export const resolveProvider = async (prefix: string): Promise<ResolvedProvider | null> => {
  if (prefix === "anthropic" && env.anthropicKey) return { kind: "anthropic", apiKey: env.anthropicKey, baseUrl: null };
  if (prefix === "openai" && env.openaiKey) return { kind: "openai", apiKey: env.openaiKey, baseUrl: "https://api.openai.com/v1" };
  if (prefix === "openrouter" && env.openrouterKey) return { kind: "openrouter", apiKey: env.openrouterKey, baseUrl: OPENROUTER_BASE };
  const rows = await db().select().from(schema.providers);
  const row = rows.find((r) => r.id === prefix) ?? rows.find((r) => r.kind === prefix);
  if (!row) return null;
  const key = row.secretName ? await readSecret(row.secretName) : null;
  if (!key && row.kind !== "openai_compatible") return null;
  return {
    kind: row.kind,
    apiKey: key ?? "",
    baseUrl: row.baseUrl ?? (row.kind === "openai" ? "https://api.openai.com/v1" : row.kind === "openrouter" ? OPENROUTER_BASE : null),
  };
};

/** True when at least one provider has a key (bootstrap.modelReady). */
export const modelReady = async () => {
  if (env.anthropicKey || env.openaiKey || env.openrouterKey) return true;
  const rows = await db().select().from(schema.providers);
  return rows.some((r) => !!r.secretName || r.kind === "openai_compatible");
};

const splitModel = (s: string) => {
  const i = s.indexOf(":");
  return i < 0 ? { prefix: "anthropic", model: s } : { prefix: s.slice(0, i), model: s.slice(i + 1) };
};

// ---------- OpenAI-compatible adapter ----------

type OaMessage = Record<string, unknown>;

const toText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : JSON.stringify(b)))
      .join("\n");
  }
  return JSON.stringify(content);
};

const toOaMessages = (request: AgentModelRequest): OaMessage[] =>
  request.messages.flatMap((m): OaMessage[] => {
    if (m.role === "user") return [{ role: "user", content: toText(m.content) }];
    if (m.role === "assistant") {
      const c = m.content as OaMessage | string;
      return [typeof c === "string" ? { role: "assistant", content: c } : c];
    }
    return m.results.map((r) => ({ role: "tool", tool_call_id: r.toolCallId, content: r.content }));
  });

export interface OpenAiCompatibleOptions {
  model: string;
  apiKey: string;
  baseUrl: string;
  contextWindow?: number;
  headers?: Record<string, string>;
  /** Extra request fields, e.g. OpenRouter's `usage: { include: true }` for cost. */
  extra?: Record<string, unknown>;
  /** Stream the reply (SSE) and report the text so far to the sink this returns, per call. */
  stream?: SinkFactory;
  /**
   * Explicit prompt-cache breakpoints for Anthropic models behind this endpoint (OpenRouter's
   * `anthropic/*`). Other providers cache on their own, so nothing is added for them.
   */
  anthropicCache?: boolean;
}

const EPHEMERAL = { type: "ephemeral" } as const;

/** Text content as one part carrying a cache breakpoint. Non-text content is left alone. */
const cachePart = (content: unknown): unknown => {
  if (typeof content === "string") return content ? [{ type: "text", text: content, cache_control: EPHEMERAL }] : content;
  if (Array.isArray(content) && content.length) {
    const parts = content.map((p) => (p && typeof p === "object" ? { ...(p as object) } : p)) as Record<string, unknown>[];
    const last = parts[parts.length - 1];
    if (last && typeof last === "object" && last.type === "text") last.cache_control = EPHEMERAL;
    return parts;
  }
  return content;
};

/**
 * Two of Anthropic's four breakpoints: the system prompt (which, with the tools before it, is the
 * stable prefix) and the last message, so the history read so far is cached for the next turn.
 */
const withCacheBreakpoints = (messages: OaMessage[]): OaMessage[] => {
  const out = messages.map((m) => ({ ...m }));
  const sys = out.find((m) => m.role === "system");
  if (sys) sys.content = cachePart(sys.content);
  const last = out[out.length - 1];
  if (last && last !== sys && last.content) last.content = cachePart(last.content);
  return out;
};

/** The chat.completions request body for one model call. */
export const chatRequestBody = (opts: OpenAiCompatibleOptions, request: AgentModelRequest): Record<string, unknown> => {
  const system = request.system ?? "";
  const plain: OaMessage[] = [...(system ? [{ role: "system", content: system }] : []), ...toOaMessages(request)];
  const messages = opts.anthropicCache && opts.model.startsWith("anthropic/") ? withCacheBreakpoints(plain) : plain;
  const tc = request.toolChoice;
  return {
    ...(opts.extra ?? {}),
    model: opts.model,
    messages,
    ...(opts.stream ? { stream: true } : {}),
    ...(request.tools.length
      ? {
          tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } })),
          tool_choice: !tc || tc === "auto" ? "auto" : tc === "none" ? "none" : tc === "required" ? "required" : { type: "function", function: { name: tc.tool } },
        }
      : {}),
  };
};

export const openaiCompatible = (opts: OpenAiCompatibleOptions): AgentModel => {
  const m = agentModel(async (request: AgentModelRequest): Promise<AgentModelResponse> => {
    const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(opts.headers ?? {}), ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
      body: JSON.stringify(chatRequestBody(opts, request)),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const err = new ModelError(providerErrorSentence(opts.baseUrl, opts.model, res.status, body), res.status);
      if (res.status >= 400 && res.status < 500 && ![401, 403, 408, 409, 429].includes(res.status)) throw new NonRetriableError(err.message, { cause: err });
      throw err;
    }
    if (opts.stream) return readChatStream(res, opts.model, await opts.stream().catch(() => null));
    const body = (await res.json()) as {
      model?: string;
      choices: { message: { content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason: string }[];
      usage?: OaUsage;
    };
    const choice = body.choices[0];
    if (!choice) throw new ModelError(`${opts.model} returned no choices`, 500);
    const toolCalls = (choice.message.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) }));
    return {
      message: { role: "assistant", content: { role: "assistant", ...choice.message } },
      text: choice.message.content ?? undefined,
      toolCalls,
      usage: toUsage(body.usage),
      model: body.model ?? opts.model,
      details: { finishReason: choice.finish_reason, model: body.model ?? opts.model },
    };
  });
  if (opts.contextWindow) (m as AgentModel).contextWindow = opts.contextWindow;
  return m;
};

export class ModelError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

// ---------- Resolution and fallback ----------

const openRouterModel = (model: string, apiKey: string, stream?: SinkFactory) =>
  openaiCompatible({
    model,
    apiKey,
    baseUrl: OPENROUTER_BASE,
    headers: OPENROUTER_HEADERS,
    extra: { usage: { include: true } },
    contextWindow: 200_000,
    stream,
    anthropicCache: true,
  });

/**
 * anthropic() with our own SDK client, so its streamed reply (`stream: true`) can be watched through
 * the SDK's MessageStream events. The SDK still builds the request and reads the final message.
 */
const streamingAnthropic = (model: string, apiKey: string, baseURL: string | null, stream: SinkFactory): AgentModel => {
  const real = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}), timeout: 300_000, maxRetries: 0 });
  let sink: StreamSink | null = null;
  const client = {
    messages: {
      create: (params: unknown, options?: unknown) => real.messages.create(params as never, options as never) as never,
      stream: (params: unknown, options?: unknown) => {
        const s = real.messages.stream(params as never, options as never);
        const k = sink;
        if (k) {
          s.on("text", (_delta, snapshot) => k.text(snapshot));
          s.on("thinking", (_delta, snapshot) => k.reasoning(snapshot));
        }
        return s as never;
      },
    },
  };
  const inner = anthropic({ model, client, stream: true });
  const m = agentModel(async (request: AgentModelRequest) => {
    sink = await stream().catch(() => null);
    try {
      return await inner(request);
    } finally {
      sink?.flush();
      sink = null;
    }
  });
  return Object.assign(m, { contextWindow: inner.contextWindow, placesBriefing: inner.placesBriefing });
};

/** Builds one model from "provider:model". Null when its provider has no key. `stream` turns on streaming. */
export const buildModel = async (spec: string, stream?: SinkFactory): Promise<AgentModel | null> => {
  const { prefix, model } = splitModel(spec);
  const p = await resolveProvider(prefix);
  if (!p) {
    // No direct key: route a known model through OpenRouter when it is set up.
    const or = prefix === "openrouter" ? null : await resolveProvider("openrouter");
    const orId = toOpenRouterId(prefix, model);
    return or && orId ? openRouterModel(orId, or.apiKey, stream) : null;
  }
  if (p.kind === "openrouter") return openRouterModel(model, p.apiKey, stream);
  if (p.kind === "anthropic") {
    if (stream) return streamingAnthropic(model, p.apiKey, p.baseUrl, stream);
    return anthropic({ model, apiKey: p.apiKey, ...(p.baseUrl ? { baseURL: p.baseUrl } : {}) });
  }
  return openaiCompatible({ model, apiKey: p.apiKey, baseUrl: p.baseUrl ?? "https://api.openai.com/v1", stream });
};

/** Overload, timeout and auth failures move to the next model; refusals and bad requests never do. */
export const shouldFallBack = (err: unknown) => {
  if (err instanceof NonRetriableError) return false;
  const status = (err as { status?: number })?.status;
  if (typeof status === "number") return [401, 403, 408, 429, 500, 502, 503, 504, 529].includes(status);
  const msg = String((err as Error)?.message ?? err);
  return /overloaded|timeout|timed out|ECONNRESET|ECONNREFUSED|fetch failed|authentication/i.test(msg);
};

/**
 * Wraps an ordered list of models. The same call moves to the next model after a fall-back-able
 * failure; the model that answered is reported in `details.model` and `details.fallbackReason`.
 */
export const fallbackChain = (chain: { spec: string; model: AgentModel }[]): AgentModel => {
  if (chain.length === 1) return chain[0]!.model;
  const m = agentModel(async (request: AgentModelRequest): Promise<AgentModelResponse> => {
    let reason: string | null = null;
    for (let i = 0; i < chain.length; i++) {
      const { spec, model } = chain[i]!;
      try {
        const res = await model(request);
        return { ...res, details: { ...(res.details ?? {}), model: spec, fallbackReason: reason } };
      } catch (err) {
        if (i === chain.length - 1 || !shouldFallBack(err)) throw err;
        reason = `${spec}: ${String((err as Error)?.message ?? err).slice(0, 160)}`;
      }
    }
    throw new Error("No model answered");
  });
  const cw = chain[0]!.model.contextWindow;
  if (cw) (m as AgentModel).contextWindow = cw;
  return m;
};

/** The primary model plus fallbacks, skipping any without a key. Throws a plain error if none. */
export const modelForConfig = async (primary: string, fallbacks: string[], stream?: SinkFactory): Promise<AgentModel> => {
  const chain: { spec: string; model: AgentModel }[] = [];
  for (const spec of [primary, ...fallbacks]) {
    const model = await buildModel(spec, stream);
    if (model) chain.push({ spec, model });
  }
  if (chain.length === 0) {
    // Last resort: any configured provider.
    for (const spec of [`anthropic:claude-sonnet-5-5`, OPENROUTER_DEFAULT, `openai:gpt-5.1`]) {
      const model = await buildModel(spec, stream);
      if (model) chain.push({ spec, model });
    }
  }
  if (chain.length === 0) throw new NonRetriableError("No model is set up. Add a provider key in Settings › Models.");
  return fallbackChain(chain);
};

// ---------- One-shot calls (router, web reader, summaries) ----------

/** A single, tool-less model call with a typed answer. Wrap it in step.run() inside a function. */
export const oneShot = async <T>(opts: { system: string; prompt: string; output: z.ZodType<T>; cheap?: boolean }): Promise<T> => {
  if (env.anthropicKey || (await resolveProvider("anthropic"))) {
    const p = (await resolveProvider("anthropic"))!;
    const claude = anthropic({ model: opts.cheap === false ? "claude-sonnet-5-5" : CHEAP_ANTHROPIC, apiKey: p.apiKey, maxTokens: 4000 });
    const res = await claude({ system: opts.system, prompt: opts.prompt, output: opts.output });
    return res.output as T;
  }
  const or = await resolveProvider("openrouter");
  if (or) return openRouterOneShot(or.apiKey, opts);
  const p = await resolveProvider("openai");
  const compat = p ?? (await firstCompat());
  if (!compat) throw new Error("No model is set up");
  const res = await fetch(`${(compat.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(compat.apiKey ? { authorization: `Bearer ${compat.apiKey}` } : {}) },
    body: JSON.stringify({
      model: p ? "gpt-5.1-mini" : "default",
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: `${opts.system}\nAnswer with one JSON object only.` },
        { role: "user", content: opts.prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Model answered ${res.status}`);
  const body = (await res.json()) as { choices: { message: { content: string } }[] };
  return opts.output.parse(JSON.parse(body.choices[0]?.message.content ?? "{}"));
};

/**
 * A typed one-shot call through OpenRouter. Sends the output's JSON Schema as a structured-output
 * request and in the prompt (for models that ignore response_format), then checks the reply. One
 * corrective retry with the validation error, then a plain error the caller turns into a tool error.
 */
const openRouterOneShot = async <T>(apiKey: string, opts: { system: string; prompt: string; output: z.ZodType<T>; cheap?: boolean }): Promise<T> => {
  const schema = zodToJsonSchema(opts.output);
  const messages: { role: string; content: string }[] = [
    { role: "system", content: `${opts.system}\nAnswer with one JSON object that matches this JSON Schema, and nothing else:\n${JSON.stringify(schema)}` },
    { role: "user", content: opts.prompt },
  ];
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...OPENROUTER_HEADERS, authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: opts.cheap === false ? "anthropic/claude-sonnet-5.5" : OPENROUTER_CHEAP,
        messages,
        response_format: { type: "json_schema", json_schema: { name: "answer", strict: false, schema } },
      }),
    });
    if (!res.ok) throw new ModelError(`OpenRouter answered ${res.status}`, res.status);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    const raw = (body.choices[0]?.message.content ?? "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    try {
      const parsed = opts.output.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
      lastError = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    } catch (e) {
      lastError = `not JSON (${(e as Error).message})`;
    }
    messages.push({ role: "assistant", content: raw }, { role: "user", content: `That did not match the schema: ${lastError}. Reply with the corrected JSON object only.` });
  }
  throw new Error(`The model's answer didn't match the expected shape: ${lastError}`);
};

const zodToJsonSchema = (schema: z.ZodType): Record<string, unknown> => {
  try {
    return zodJsonSchema(schema) as Record<string, unknown>;
  } catch {
    return { type: "object" };
  }
};

const firstCompat = async () => {
  const [row] = await db().select().from(schema.providers).where(eq(schema.providers.kind, "openai_compatible"));
  return row ? resolveProvider(row.id) : null;
};

/**
 * One plain sentence naming the provider (spec §13), from a provider's error body. Only the
 * provider's own message is kept; anything else in the body (account ids, request ids) is dropped.
 */
export const providerErrorSentence = (baseUrl: string, model: string, status: number, body: string): string => {
  const provider = /openrouter\.ai/.test(baseUrl) ? "OpenRouter" : /api\.openai\.com/.test(baseUrl) ? "OpenAI" : "The model provider";
  let message = "";
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof parsed.error === "string" ? parsed.error : parsed.error?.message ?? parsed.message;
    if (typeof m === "string") message = m;
  } catch {
    /* not JSON */
  }
  message = message.replace(/\s+/g, " ").trim().slice(0, 200);
  return `${provider} couldn't run ${model} (${status})${message ? `: ${message.replace(/\.$/, "")}` : ""}.`;
};
