import { describe, expect, it } from "vitest";
import { readChatStream, throttledSink } from "../src/inngest/chatStream";

const sse = (parts: string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(new TextEncoder().encode(p));
        c.close();
      },
    }),
  );

const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

describe("streamed chat.completions", () => {
  it("accumulates text and a split tool call into one response, with usage from the last chunk", async () => {
    const body = [
      ": OPENROUTER PROCESSING\n\n",
      ev({ model: "anthropic/claude-sonnet-5.5", choices: [{ delta: { content: "Let me " } }] }),
      ev({ choices: [{ delta: { content: "check." } }] }),
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "web_search", arguments: '{"que' } }] } }] }),
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"inngest"}' } }] }, finish_reason: "tool_calls" }] }),
      ev({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.002 } }),
      "data: [DONE]\n\n",
    ].join("");
    // Split mid-line to check the SSE parser joins across reads.
    const texts: string[] = [];
    const sink = throttledSink((kind, full) => kind === "text" && texts.push(full), 0);
    const res = await readChatStream(sse([body.slice(0, 77), body.slice(77, 201), body.slice(201)]), "m", sink);

    expect(res.text).toBe("Let me check.");
    expect(res.toolCalls).toEqual([{ id: "call_1", name: "web_search", input: { query: "inngest" } }]);
    expect(res.usage).toEqual({ input: 10, output: 5, usd: 0.002 });
    expect(res.model).toBe("anthropic/claude-sonnet-5.5");
    expect(res.details).toMatchObject({ finishReason: "tool_calls" });
    expect(res.message.content).toMatchObject({
      role: "assistant",
      content: "Let me check.",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "web_search", arguments: '{"query":"inngest"}' } }],
    });
    expect(texts.at(-1)).toBe("Let me check.");
  });
});
