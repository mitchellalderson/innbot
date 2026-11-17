// A later run in a conversation keeps what the first was started with (taint, a child's ceiling).
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initDb } from "../src/db/client";
import { createAgent } from "../src/services/agents";
import { createConversation, createRun, finishRun, taintRun } from "../src/services/runs";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

describe("runs in one conversation", () => {
  it("stay tainted once the thread has read untrusted content", async () => {
    const agent = await createAgent({ name: "Taint check" });
    const conv = await createConversation({ channelId: agent.dmChannelId, agentId: agent.id, kind: "channel" });
    const first = await createRun({ conversationId: conv.id, channelId: agent.dmChannelId, agentId: agent.id });
    await taintRun(first.id);
    await finishRun(first.id, "completed");
    const next = await createRun({ conversationId: conv.id, channelId: agent.dmChannelId, agentId: agent.id, tainted: false });
    expect(next.tainted).toBe(true);
  });
  it("keep a sub-agent's ceiling when the user messages it again", async () => {
    const agent = await createAgent({ name: "Ceiling check" });
    const parent = { runId: "run_parent", agentId: agent.id, autonomyCeiling: "read_only" as const, toolAllowlist: null, readOnly: true, mayPost: false, stepLimit: 12, tokenBudget: 1000 };
    const conv = await createConversation({ channelId: agent.dmChannelId, agentId: agent.id, kind: "subagent", parentRunId: "run_parent", label: "scan", parent });
    const again = await createRun({ conversationId: conv.id, channelId: agent.dmChannelId, agentId: agent.id });
    expect(again.autonomy).toBe("read_only");
    expect(again.parentRunId).toBe("run_parent");
  });
});
