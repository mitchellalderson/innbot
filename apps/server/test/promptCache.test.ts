import { describe, expect, it } from "vitest";
import type { AgentModelRequest } from "inngest/experimental/agents";
import { chatRequestBody } from "../src/inngest/models";

const request = {
  system: "You are Home.",
  messages: [
    { role: "user", content: "Hi" },
    { role: "assistant", content: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: "{}" } }] } },
    { role: "tool", results: [{ toolCallId: "c1", content: "result" }] },
  ],
  tools: [],
  turn: 2,
  maxTurns: 40,
} as unknown as AgentModelRequest;

const opts = (model: string) => ({ model, apiKey: "k", baseUrl: "https://openrouter.ai/api/v1", anthropicCache: true });
const marked = (body: Record<string, unknown>) => JSON.stringify(body).split('"cache_control"').length - 1;

describe("prompt caching on OpenRouter", () => {
  it("marks the system prompt and the last message for anthropic/* models only", () => {
    const body = chatRequestBody(opts("anthropic/claude-sonnet-5.5"), request) as { messages: { role: string; content: unknown }[] };
    expect(body.messages[0]!.content).toEqual([{ type: "text", text: "You are Home.", cache_control: { type: "ephemeral" } }]);
    expect(body.messages.at(-1)).toMatchObject({ role: "tool", content: [{ type: "text", text: "result", cache_control: { type: "ephemeral" } }] });
    expect(marked(body)).toBe(2);

    const other = chatRequestBody(opts("openai/gpt-5.1"), request) as { messages: { content: unknown }[] };
    expect(marked(other)).toBe(0);
    expect(other.messages[0]!.content).toBe("You are Home.");
  });
});
