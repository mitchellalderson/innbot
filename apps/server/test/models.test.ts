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
