import { beforeAll, describe, expect, it } from "vitest";
import { agentModel, type AgentModelRequest } from "inngest/experimental/agents";
import { initDb } from "../src/db/client";
import { env } from "../src/env";
import { collapseRuns, exportExamples, recordOneShot, requestMessages, toJsonl, withCapture, type ExportRow } from "../src/services/training";

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

const request: AgentModelRequest = {
  system: "You are scout.",
  briefing: { runtime: "Tools: search.", situation: "Channel #general." },
  turn: 2,
  maxTurns: 40,
  tools: [{ name: "search", description: "Search the web", input_schema: { type: "object", properties: { q: { type: "string" } } } }],
  messages: [
    { role: "user", content: [{ type: "text", text: "The user:\nFind X" }, { type: "file", name: "plan.pdf" } as never] },
    // Anthropic keeps content blocks; an OpenAI-compatible model keeps the chat message.
    { role: "assistant", content: [{ type: "thinking", thinking: "look it up" }, { type: "text", text: "Searching." }, { type: "tool_use", id: "c1", name: "search", input: { q: "X" } }] },
    { role: "tool", results: [{ toolCallId: "c1", name: "search", input: { q: "X" }, content: "X is 42" }] },
  ],
};

describe("training capture", () => {
  it("records the prompt the model saw in chat format", () => {
    expect(requestMessages(request)).toEqual([
      { role: "system", content: "You are scout.\n\nTools: search.\n\nChannel #general." },
      { role: "user", content: "The user:\nFind X\n[file: plan.pdf]" },
      {
        role: "assistant",
        content: "Searching.",
        tool_calls: [{ id: "c1", type: "function", function: { name: "search", arguments: '{"q":"X"}' } }],
        reasoning: "look it up",
      },
      { role: "tool", tool_call_id: "c1", content: "X is 42" },
    ]);
  });

  it("records each call once and exports what passes the filters", async () => {
    env.trainingCapture = true;
    const reply = { role: "assistant" as const, content: { role: "assistant", content: "X is 42.", reasoning: "easy" } };
    const model = withCapture(agentModel(async () => ({ message: reply, text: "X is 42.", toolCalls: [], model: "m" })), { kind: "agent_turn", spec: "openrouter:m" });
    await model(request);
    await model(request); // a retried step: same prompt and reply
    await recordOneShot({ rawSystem: "Route the message to an agent", system: "Route…schema", prompt: "hi", answer: { agent: "scout" }, teacher: "anthropic:h" });
    env.trainingCapture = false;

    // An agent call with no run row is dropped unless failed runs are kept; one-shots stay.
    const strict = await exportExamples();
    expect(strict.map((r) => [r.kind, r.task])).toEqual([["one_shot", "route-the-message-to-an-agent"]]);
    const all = await exportExamples({ includeFailed: true });
    expect(all).toHaveLength(2);
    const line = JSON.parse(toJsonl(all[0]!));
    expect(line.tools[0]).toEqual({ type: "function", function: { name: "search", description: "Search the web", parameters: request.tools[0]!.input_schema } });
    expect(line.messages.at(-1)).toEqual({ role: "assistant", content: "X is 42." });
    expect(JSON.parse(toJsonl(all[0]!, { reasoning: true })).messages.at(-1).reasoning).toBe("easy");
    expect(JSON.parse(toJsonl(all[1]!)).messages.at(-1).content).toBe('{"agent":"scout"}');
  });

  it("collapses a run's calls into the longest conversation", () => {
    const u = { role: "user" as const, content: "q" };
    const a1 = { role: "assistant" as const, content: null, tool_calls: [{ id: "1", type: "function" as const, function: { name: "t", arguments: "{}" } }] };
    const t1 = { role: "tool" as const, tool_call_id: "1", content: "r" };
    const a2 = { role: "assistant" as const, content: "done" };
    const row = (id: string, messages: ExportRow["messages"], reply: ExportRow["reply"]): ExportRow => ({ id, kind: "agent_turn", task: null, runId: "run1", teacher: "m", messages, tools: [], reply });
    const out = collapseRuns([row("a", [u], a1), row("b", [u, a1, t1], a2), row("c", [u], { role: "assistant", content: "other" })]);
    expect(out.map((r) => r.id)).toEqual(["b", "c"]);
  });
});
