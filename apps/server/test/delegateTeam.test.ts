// delegate_team: pieces go to several teammates at once, every report comes back, one batch card.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

vi.mock("inngest", async (orig) => ({ ...(await orig<object>()), step: { run: (_id: string, fn: () => unknown) => fn() } }));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

import { db, initDb, schema } from "../src/db/client";
import { createAgent, defaultConfig, getAgentRow } from "../src/services/agents";
import { createConversation, createRun } from "../src/services/runs";
import { bindWorker, delegateTeam } from "../src/inngest/tools/team";
import type { ToolRunCtx } from "../src/inngest/tools/wrap";

let ctx: ToolRunCtx;
const started: string[] = [];

beforeAll(async () => {
  await initDb({ url: "memory://" });
  const scout = await createAgent({ name: "Scout" });
  const researcher = await createAgent({ name: "Researcher" });
  const lead = await createAgent({ name: "Analyst" });
  const leadRow = (await getAgentRow(lead.id))!;
  const conv = await createConversation({ channelId: lead.dmChannelId!, agentId: lead.id, kind: "channel" });
  const run = await createRun({ conversationId: conv.id, channelId: lead.dmChannelId!, agentId: lead.id });
  const [channel] = await db().select().from(schema.channels).where(eq(schema.channels.id, lead.dmChannelId!));
  ctx = {
    runId: run.id,
    callId: "tc_test",
    run: {
      agent: leadRow,
      config: { ...(await defaultConfig()), canHandTo: [scout.id, researcher.id] },
      channel: channel!,
      data: { hops: 0, parent: null },
    } as unknown as ToolRunCtx["run"],
  };
  // Both delegates must have started before either finishes: they run in parallel.
  let release!: () => void;
  const bothStarted = new Promise<void>((r) => (release = r));
  bindWorker((data) => {
    started.push(data.text);
    if (started.length === 2) release();
    return { result: async () => (await bothStarted, `Report from ${data.agentId === scout.id ? "Scout" : "Researcher"}`) };
  });
});

describe("delegate_team", () => {
  it("starts every piece at once and returns every report in one batch", async () => {
    const out = (await delegateTeam.run!({ tasks: [{ agent: "@scout", brief: "What do people say about sandboxes?" }, { agent: "researcher", brief: "What do competitors offer?" }] }, ctx)) as {
      reports: { agent: string; status: string; report: string }[];
    };
    expect(out.reports.map((r) => [r.agent, r.status, r.report])).toEqual([
      ["@scout", "done", "Report from Scout"],
      ["@researcher", "done", "Report from Researcher"],
    ]);
    expect(started[0]).toMatch(/Researcher is working on other parts in parallel/);
    const [batch] = await db().select().from(schema.subagentBatches);
    expect(batch!.children).toHaveLength(2);
    const [card] = await db().select().from(schema.posts).where(eq(schema.posts.text, "Handed to Scout and Researcher"));
    expect(card).toBeTruthy();
  });

  it("refuses teammates outside the roster", async () => {
    const out = await delegateTeam.run!({ tasks: [{ agent: "@scout", brief: "a" }, { agent: "@ghost", brief: "b" }] }, ctx);
    expect(JSON.stringify(out)).toContain("@ghost");
  });
});
