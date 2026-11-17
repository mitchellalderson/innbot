// Decision model: the Decisions API path, the fast-model fallback, and the memory gate. fetch, the
// provider lookup, settings and oneShot are mocked; no network or model.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide, DECISIONS_URL } from "../src/inngest/decisions";
import { sweepMemories } from "../src/services/memorySweep";

const oneShot = vi.hoisted(() => vi.fn());
const resolveProvider = vi.hoisted(() => vi.fn());
vi.mock("../src/inngest/models", async (orig) => ({ ...(await orig<object>()), oneShot, resolveProvider }));
vi.mock("../src/services/settings", async (orig) => ({
  ...(await orig<object>()),
  getSettings: async () => ({ decisionModel: "openrouter:liquid/d1.2-ultra", fastModel: "anthropic:claude-haiku-5-5" }),
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  oneShot.mockReset();
  resolveProvider.mockReset().mockResolvedValue({ kind: "openrouter", apiKey: "sk-test", baseUrl: null });
});
afterEach(() => vi.unstubAllGlobals());

const questions = {
  who: { type: "choice", instructions: "Who should reply?", criteria: { writer: "Drafts posts", analyst: "Reads numbers" } },
  urgent: { type: "noul", instructions: "Is this urgent?" },
} as const;

describe("decide", () => {
  it("asks the Decisions API and checks each answer's type", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        id: "gen-1",
        model: "liquid/d1.2-ultra",
        answers: { who: { type: "choice", choice: "analyst", probabilities: { writer: 0.1, analyst: 0.9 }, confidence: 0.9 }, urgent: { type: "score", score: 1 } },
        usage: { input_tokens: 40, output_tokens: 0, cost: 0.00001 },
      }),
    );
    const d = await decide({ state: "What were last week's signups?", questions });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(DECISIONS_URL);
    expect(JSON.parse(init.body)).toMatchObject({ model: "liquid/d1.2-ultra", state: "What were last week's signups?", questions });
    expect(d.via).toBe("decisions");
    expect(d.answers.who).toMatchObject({ type: "choice", choice: "analyst" });
    expect(d.answers.urgent).toBeUndefined(); // wrong type counts as unanswered
    expect(d.usage).toEqual({ inputTokens: 40, outputTokens: 0, usd: 0.00001 });
    expect(oneShot).not.toHaveBeenCalled();
  });

  it("falls back to the fast model on an error, in the same shape", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 503 }));
    oneShot.mockResolvedValueOnce({ who: { choice: "writer" }, urgent: { noul: 0.2 } });
    const d = await decide({ state: "Draft a launch post", questions });
    expect(d.via).toBe("fast_model");
    expect(d.answers).toEqual({ who: { type: "choice", choice: "writer" }, urgent: { type: "noul", noul: 0.2 } });
  });

  it("falls back without a key, and throws with fallback: false", async () => {
    resolveProvider.mockResolvedValue(null);
    oneShot.mockResolvedValueOnce({ who: { choice: "writer" }, urgent: { noul: 1 } });
    expect((await decide({ state: "x", questions })).via).toBe("fast_model");
    await expect(decide({ state: "x", questions, fallback: false })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("memory gate", () => {
  it("skips extraction when the decision model says no", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ answers: { remember: { type: "noul", noul: 0.1 } } }));
    const saved = await sweepMemories({
      agent: { id: "agt_1", name: "Chief", slug: "chief" },
      memoryMode: "private",
      channelId: "ch_1",
      runId: "run_1",
      userText: "thanks!",
      answer: "Any time.",
      tainted: false,
    });
    expect(saved).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(oneShot).not.toHaveBeenCalled();
  });
});
