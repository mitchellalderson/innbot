import { describe, expect, it } from "vitest";
import { toOpenRouterId } from "../src/inngest/models";

describe("OpenRouter model routing", () => {
  it("maps saved direct-provider models to OpenRouter ids", () => {
    expect(toOpenRouterId("anthropic", "claude-sonnet-5-5")).toBe("anthropic/claude-sonnet-5.5");
    expect(toOpenRouterId("anthropic", "claude-haiku-5-5")).toBe("anthropic/claude-haiku-5.5");
    expect(toOpenRouterId("openai", "gpt-5.6-sol")).toBe("openai/gpt-5.6-sol");
    expect(toOpenRouterId("ollama", "llama")).toBeNull();
  });
});

import { providerErrorSentence } from "../src/inngest/models";

describe("provider errors", () => {
  it("are one plain sentence with no account details", () => {
    const body = JSON.stringify({ error: { message: "x/y is not a valid model ID", code: 400 }, user_id: "user_123" });
    const s = providerErrorSentence("https://openrouter.ai/api/v1", "x/y", 400, body);
    expect(s).toBe("OpenRouter couldn't run x/y (400): x/y is not a valid model ID.");
    expect(s).not.toContain("user_123");
  });
});

import { vi } from "vitest";
import { z } from "zod";
import { jsonOneShot } from "../src/inngest/models";

describe("one-shot options", () => {
  it("turns reasoning off and caps tokens on OpenRouter only", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
    });
    const opts = { system: "s", prompt: "p", output: z.object({ ok: z.boolean() }), reasoning: false as const, maxTokens: 200 };
    await jsonOneShot({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", model: "m" }, opts);
    await jsonOneShot({ baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "m" }, opts);
    vi.unstubAllGlobals();
    expect(bodies[0]).toMatchObject({ reasoning: { enabled: false }, max_tokens: 200 });
    expect(bodies[1]).not.toHaveProperty("reasoning");
    expect(bodies[1]).not.toHaveProperty("max_tokens");
  });

  it("gives every request a deadline, so a stalled provider can't hang a tool", async () => {
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", async (_u: unknown, init?: RequestInit) => {
      signal = init?.signal;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
    });
    await jsonOneShot({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", model: "m" }, { system: "s", prompt: "p", output: z.object({ ok: z.boolean() }) });
    vi.unstubAllGlobals();
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});
