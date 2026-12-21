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
import { mine } from "../db/scope";
import { env } from "../env";
import { readSecret } from "../services/secrets";
import { getSettings } from "../services/settings";
import type { Settings } from "@innbot/shared";
import { parseArgs, readChatStream, toUsage, type OaUsage, type SinkFactory, type StreamSink } from "./chatStream";
import { anthropicRequest, toOaPart, withFiles, type FileHooks } from "./fileParts";
import { recordOneShot } from "../services/training";


// ---------- OpenRouter ----------
export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT = "openrouter:anthropic/claude-sonnet-5.5";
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

/**
 * Server env model keys. Model keys are per user (§13), so with accounts they apply only when the
 * operator opts in (SHARED_MODEL_KEYS=1); a single-user install (AUTH_MODE=none) always uses them.
 */
export const envKeys = () =>
  env.authMode === "none" || env.sharedModelKeys
    ? { anthropicKey: env.anthropicKey, openaiKey: env.openaiKey, openrouterKey: env.openrouterKey }
    : { anthropicKey: "", openaiKey: "", openrouterKey: "" };

/** Finds the key for a provider prefix, for the user the run acts for: env first, then their saved provider. */
export const resolveProvider = async (prefix: string): Promise<ResolvedProvider | null> => {
  const env = envKeys();
  if (prefix === "anthropic" && env.anthropicKey) return { kind: "anthropic", apiKey: env.anthropicKey, baseUrl: null };
  if (prefix === "openai" && env.openaiKey) return { kind: "openai", apiKey: env.openaiKey, baseUrl: "https://api.openai.com/v1" };
  if (prefix === "openrouter" && env.openrouterKey) return { kind: "openrouter", apiKey: env.openrouterKey, baseUrl: OPENROUTER_BASE };
  const rows = await db().select().from(schema.providers).where(mine(schema.providers));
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
  const env = envKeys();
  if (env.anthropicKey || env.openaiKey || env.openrouterKey) return true;
  const rows = await db().select().from(schema.providers).where(mine(schema.providers));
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

/** User content: a string stays a string; content blocks (text, native files) become parts. */
const toOaUserContent = (content: unknown): unknown => (Array.isArray(content) ? content.map((b) => toOaPart(b as never)) : toText(content));

const toOaMessages = (request: AgentModelRequest): OaMessage[] =>
  request.messages.flatMap((m): OaMessage[] => {
    if (m.role === "user") return [{ role: "user", content: toOaUserContent(m.content) }];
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

// ---------- Context windows (per model; spec §13 lesson: never one fixed limit) ----------

const DEFAULT_CONTEXT = 200_000;
let openRouterWindows: { at: number; byId: Map<string, number> } | null = null;

/** OpenRouter's public model list (no key needed), cached for an hour. */
const openRouterContextWindows = async (): Promise<Map<string, number>> => {
  if (openRouterWindows && Date.now() - openRouterWindows.at < 3_600_000) return openRouterWindows.byId;
  try {
    const res = await fetch(`${OPENROUTER_BASE}/models`);
    const body = (await res.json()) as { data?: { id: string; context_length?: number }[] };
    const byId = new Map((body.data ?? []).filter((m) => m.context_length).map((m) => [m.id, m.context_length!] as const));
    openRouterWindows = { at: Date.now(), byId };
  } catch {
    openRouterWindows = { at: Date.now(), byId: openRouterWindows?.byId ?? new Map() };
  }
  return openRouterWindows.byId;
};

/** The context window, in tokens, of the model a spec ("provider:model") resolves to. */
export const contextWindowFor = async (spec: string): Promise<number> => {
  const rows = await db().select({ models: schema.providers.models }).from(schema.providers).where(mine(schema.providers));
  for (const r of rows) {
    const hit = r.models.find((m) => m.id === spec && m.contextWindow);
    if (hit?.contextWindow) return hit.contextWindow;
  }
  const { prefix, model } = splitModel(spec);
  const direct = await resolveProvider(prefix);
  const orId = prefix === "openrouter" ? model : !direct || direct.kind === "openrouter" ? toOpenRouterId(prefix, model) : null;
  if (orId) return (await openRouterContextWindows()).get(orId) ?? DEFAULT_CONTEXT;
  return DEFAULT_CONTEXT;
};

const openRouterModel = async (model: string, apiKey: string, stream?: SinkFactory, thinking: Settings["thinking"] = "off") =>
  openaiCompatible({
    model,
    apiKey,
    baseUrl: OPENROUTER_BASE,
    headers: OPENROUTER_HEADERS,
    // OpenRouter maps effort to each provider's own thinking setting and ignores it for models
    // that can't think.
    extra: { usage: { include: true }, ...(thinking !== "off" ? { reasoning: { effort: thinking } } : {}) },
    contextWindow: (await openRouterContextWindows()).get(model) ?? DEFAULT_CONTEXT,
    stream,
    anthropicCache: true,
  });

type AnthropicKey = { apiKey: string; baseUrl: string | null };

/** The steps that call a model already retry, so the client doesn't retry on top of them. */
const anthropicClient = ({ apiKey, baseUrl }: AnthropicKey) => new Anthropic({ apiKey, baseURL: baseUrl ?? undefined, timeout: 300_000, maxRetries: 0 });

/**
 * anthropic() with our own SDK client, so its streamed reply (`stream: true`) can be watched through
 * the SDK's MessageStream events. The SDK still builds the request and reads the final message.
 */
const streamingAnthropic = (model: string, provider: AnthropicKey, stream: SinkFactory): AgentModel => {
  const real = anthropicClient(provider);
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
      return await inner(anthropicRequest(request));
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
  const { thinking } = await getSettings();
  if (!p) {
    // No direct key: route a known model through OpenRouter when it is set up.
    const or = prefix === "openrouter" ? null : await resolveProvider("openrouter");
    const orId = toOpenRouterId(prefix, model);
    return or && orId ? openRouterModel(orId, or.apiKey, stream, thinking) : null;
  }
  if (p.kind === "openrouter") return openRouterModel(model, p.apiKey, stream, thinking);
  if (p.kind === "anthropic") {
    if (stream) return streamingAnthropic(model, p, stream);
    const inner = anthropic({ model, client: anthropicClient(p) });
    const m = agentModel(async (request: AgentModelRequest) => inner(anthropicRequest(request)));
    return Object.assign(m, { contextWindow: inner.contextWindow, placesBriefing: inner.placesBriefing });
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

/**
 * The primary model plus fallbacks, skipping any without a key. Throws a plain error if none.
 * With `files`, native file markers in user messages are expanded at each call.
 */
export const modelForConfig = async (primary: string, fallbacks: string[], stream?: SinkFactory, files?: FileHooks): Promise<AgentModel> => {
  const chain: { spec: string; model: AgentModel }[] = [];
  for (const spec of [primary, ...fallbacks]) {
    const model = await buildModel(spec, stream);
    if (model) chain.push({ spec, model });
  }
  if (chain.length === 0) {
    // Last resort: the user's default model, then any configured provider.
    const { defaultModel } = await getSettings();
    for (const spec of [defaultModel, `anthropic:claude-sonnet-5-5`, OPENROUTER_DEFAULT, `openai:gpt-5.1`]) {
      const model = await buildModel(spec, stream);
      if (model) chain.push({ spec, model });
    }
  }
  if (chain.length === 0) throw new NonRetriableError("No model is set up. Add a provider key in Settings › Models.");
  const model = fallbackChain(chain);
  return files ? withFiles(model, files) : model;
};

// ---------- One-shot calls (router, web reader, summaries) ----------

/** A single, tool-less model call with a typed answer. Wrap it in step.run() inside a function. */
export const oneShot = async <T>(opts: OneShotOpts<T>): Promise<T> => {
  const settings = await getSettings();
  // Quick calls (routing, web reading, summaries, memory) use the fast model from Settings; the
  // few that need care use the default model. Each falls back to the other if its provider is gone.
  const specs = opts.fast === false ? [settings.defaultModel, settings.fastModel] : [settings.fastModel, settings.defaultModel];
  let lastErr: unknown = null;
  for (const spec of specs) {
    const target = await oneShotTarget(spec);
    if (!target) continue;
    // A stalled provider used to hang the tool (and its run) until the worker gave up.
    let answer: T;
    try {
      answer = await withTimeout(target.call(opts), ONE_SHOT_TIMEOUT_MS, `${spec} didn't answer within ${ONE_SHOT_TIMEOUT_MS / 1000}s`);
    } catch (e) {
      if (!shouldFallBack(e)) throw e;
      lastErr = e; // the other model may answer
      continue;
    }
    await recordOneShot({
      task: opts.task,
      rawSystem: opts.system,
      system: oneShotSystem(opts.system, zodToJsonSchema(opts.output)),
      prompt: opts.prompt,
      answer,
      teacher: spec,
    });
    return answer;
  }
  if (lastErr) throw lastErr;
  throw new Error("No model is set up");
};

/** How long one quick model call (web reading, routing, summaries) may take. */
export const ONE_SHOT_TIMEOUT_MS = 90_000;

const withTimeout = <T>(p: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out: ${message}`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
};

type OneShotOpts<T> = {
  /** Names the task in training data (services/training.ts). Default: from the system prompt. */
  task?: string;
  system: string;
  prompt: string;
  output: z.ZodType<T>;
  fast?: boolean;
  /**
   * false turns reasoning off where the provider lets us (OpenRouter: `reasoning: { enabled: false }`).
   * Direct Anthropic one-shots don't think unless asked, and other endpoints never get the field.
   */
  reasoning?: false;
  /** Caps the answer's tokens (Anthropic, OpenRouter). Other endpoints ignore it. */
  maxTokens?: number;
};

/** How to make a one-shot call to "provider:model", or null if that provider isn't set up. */
const oneShotTarget = async (spec: string): Promise<{ call: <T>(opts: OneShotOpts<T>) => Promise<T> } | null> => {
  const { prefix, model } = splitModel(spec);
  const p = await resolveProvider(prefix);
  if (p?.kind === "anthropic") {
    return {
      call: async (opts) => {
        const claude = anthropic({ model, client: anthropicClient(p), maxTokens: opts.maxTokens ?? 4000 });
        const res = await claude({ system: opts.system, prompt: opts.prompt, output: opts.output });
        return res.output as never;
      },
    };
  }
  if (p?.kind === "openrouter") return { call: (opts) => jsonOneShot({ baseUrl: OPENROUTER_BASE, apiKey: p.apiKey, model, headers: OPENROUTER_HEADERS }, opts) };
  if (p) return { call: (opts) => jsonOneShot({ baseUrl: p.baseUrl ?? "https://api.openai.com/v1", apiKey: p.apiKey, model }, opts) };
  // No direct key for this provider: a known model can still go through OpenRouter.
  const or = prefix === "openrouter" ? null : await resolveProvider("openrouter");
  const orId = toOpenRouterId(prefix, model);
  if (or && orId) return { call: (opts) => jsonOneShot({ baseUrl: OPENROUTER_BASE, apiKey: or.apiKey, model: orId, headers: OPENROUTER_HEADERS }, opts) };
  return null;
};

/**
 * A typed one-shot call to any chat.completions endpoint. Sends the output's JSON Schema as a
 * structured-output request and in the prompt (for models that ignore response_format), then checks
 * the reply. One corrective retry with the validation error, then a plain error the caller turns
 * into a tool error. An endpoint that rejects json_schema is asked again without it. Exported for tests.
 */
export const jsonOneShot = async <T>(
  ep: { baseUrl: string; apiKey: string; model: string; headers?: Record<string, string> },
  opts: OneShotOpts<T>,
): Promise<T> => {
  const schema = zodToJsonSchema(opts.output);
  const messages: { role: string; content: string }[] = [
    { role: "system", content: oneShotSystem(opts.system, schema) },
    { role: "user", content: opts.prompt },
  ];
  let structured = true;
  let lastError = "";
  // Only OpenRouter gets these fields: other OpenAI-compatible endpoints may reject unknown ones,
  // and OpenAI's newer models refuse max_tokens.
  const openRouter = /openrouter\.ai/.test(ep.baseUrl);
  const extra = openRouter
    ? { ...(opts.reasoning === false ? { reasoning: { enabled: false } } : {}), ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}) }
    : {};
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${ep.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(ONE_SHOT_TIMEOUT_MS),
      headers: { "content-type": "application/json", ...(ep.headers ?? {}), ...(ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {}) },
      body: JSON.stringify({
        model: ep.model,
        messages,
        ...extra,
        ...(structured ? { response_format: { type: "json_schema", json_schema: { name: "answer", strict: false, schema } } } : {}),
      }),
    });
    if (res.status === 400 && structured) {
      structured = false; // this endpoint doesn't take json_schema; the prompt still carries it
      continue;
    }
    if (!res.ok) throw new ModelError(providerErrorSentence(ep.baseUrl, ep.model, res.status, await res.text().catch(() => "")), res.status);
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

/** A one-shot's instructions with the answer's JSON Schema, as chat.completions endpoints are asked. */
export const oneShotSystem = (system: string, schema: Record<string, unknown>) =>
  `${system}\nAnswer with one JSON object that matches this JSON Schema, and nothing else:\n${JSON.stringify(schema)}`;

const zodToJsonSchema = (schema: z.ZodType): Record<string, unknown> => {
  try {
    return zodJsonSchema(schema) as Record<string, unknown>;
  } catch {
    return { type: "object" };
  }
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
