import { describe, expect, it } from "vitest";
import type { AgentModel } from "inngest/experimental/agents";
import { memoryThenSummary, MEMORY_TURN } from "../src/inngest/compaction";

const fakeModel = (calls: { system?: string; tools: unknown[] }[]): AgentModel =>
  (async (req: { system?: string; tools: unknown[] }) => {
    calls.push(req);
    if (req.tools.length) return { text: "", toolCalls: [{ id: "t1", name: "remember", input: { facts: [{ text: "Prefers weekly digests.", about: "user" }, { bad: 1 }] } }], usage: { input: 1, output: 1 } };
    return { text: "Summary of earlier work.", toolCalls: [], usage: { input: 1, output: 1 } };
  }) as unknown as AgentModel;

describe("compaction memory turn", () => {
  it("saves lasting facts silently, then summarises", async () => {
    const calls: { system?: string; tools: unknown[] }[] = [];
    const saved: unknown[] = [];
    const summarise = memoryThenSummary({ model: async () => fakeModel(calls), system: async () => "You are Scout.", save: async (f) => saved.push(...f) });
    const out = await summarise({ messages: [{ role: "user", content: "I like weekly digests" }] });
    expect(out).toBe("Summary of earlier work.");
    expect(saved).toEqual([{ text: "Prefers weekly digests.", about: "user" }]);
    expect(calls[0]!.system).toContain(MEMORY_TURN);
    expect(calls[1]!.tools).toEqual([]);
  });
  it("children only summarise, and a failed memory turn doesn't block compaction", async () => {
    const calls: { system?: string; tools: unknown[] }[] = [];
    expect(await memoryThenSummary({ model: async () => fakeModel(calls), system: async () => "", save: null })({ messages: [] })).toBe("Summary of earlier work.");
    expect(calls).toHaveLength(1);
    const failing = memoryThenSummary({ model: async () => fakeModel([]), system: async () => "", save: async () => { throw new Error("db down"); } });
    expect(await failing({ messages: [] })).toBe("Summary of earlier work.");
  });
});
