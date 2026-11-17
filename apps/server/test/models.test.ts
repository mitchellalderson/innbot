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
