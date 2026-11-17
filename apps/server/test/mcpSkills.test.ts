// MCP servers and skills (§3.5): the critical paths only, against an in-memory MCP server (no network).
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseMcpConfig } from "@innbot/shared";

// Steps run inline: there's no Inngest run here.
vi.mock("inngest", async (orig) => ({ ...(await orig<typeof import("inngest")>()), step: { run: (_id: unknown, fn: () => unknown) => fn() } }));

import { db, initDb, schema } from "../src/db/client";
import { tenant } from "../src/db/scope";
import { LOCAL_ACTOR, eventActor } from "../src/lib/tenant";
import { addServer, updateServer } from "../src/services/mcp";
import { createSkill, maybeOfferSkill, qualifiesForSkillOffer, setSkillStatus, skillsForScope } from "../src/services/skills";
import { mcpSpecsFor } from "../src/inngest/tools/mcp";
import { mcpAddProblem } from "../src/inngest/tools/mcpManage";
import type { RunCtx } from "../src/inngest/context";

/** A Streamable HTTP MCP server in memory: initialize, tools/list. */
const fakeMcp = (tools: { name: string; annotations?: Record<string, boolean> }[]): typeof fetch =>
  (async (_url: unknown, init?: RequestInit) => {
    const msg = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method: string };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const result =
      msg.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Fake", version: "1" } }
        : { tools: tools.map((t) => ({ ...t, description: t.name, inputSchema: { type: "object", properties: {} } })) };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;

const ctxFor = (mcpServers: string[]): RunCtx =>
  ({
    data: { actor: eventActor(LOCAL_ACTOR), runId: "run_t", parent: null },
    agent: { id: "agt_t", name: "Scout", slug: "scout", isDefault: false },
    config: { toolScope: { builtins: [], packages: [], mcpServers, skills: null } },
    channel: { id: "ch_t" },
  }) as unknown as RunCtx;

beforeAll(async () => {
  await initDb({ url: "memory://" });
  vi.stubGlobal("fetch", fakeMcp([{ name: "search", annotations: { readOnlyHint: true } }, { name: "create-page" }, { name: "delete_page", annotations: { destructiveHint: true } }]));
});

describe("MCP servers", () => {
  it("refuses plain-text keys and offers a secret instead", async () => {
    const { drafts } = parseMcpConfig(JSON.stringify({ mcpServers: { Notion: { type: "http", url: "https://mcp.notion.test/mcp", headers: { Authorization: "Bearer ntn_abcdef1234567890" } } } }));
    expect(drafts[0]).toMatchObject({ name: "notion", auth: { type: "bearer", secret: "NOTION_TOKEN" }, secrets: [{ name: "NOTION_TOKEN", value: "ntn_abcdef1234567890" }] });
    await expect(addServer({ name: "leaky", url: "https://mcp.x.test/mcp?api_key=sk-live-1234567890abcdef", auth: { type: "none" } })).rejects.toMatchObject({ code: "plain_key" });
    expect(mcpAddProblem({ name: "x", url: "https://mcp.x.test/mcp", auth: "bearer", secret: "sk-live-1234567890abcdef" })).toMatch(/request_secret/);
  });

  it("tests before saving, then gives granted agents its tools with effects from annotations", async () => {
    const s = await addServer({ name: "fake", url: "https://mcp.fake.test/mcp", auth: { type: "none" } });
    expect(s.lastTest?.message).toBe("Connected — Fake, 3 tools");
    const specs = await mcpSpecsFor(ctxFor([s.id]));
    expect(specs.map((t) => [t.name, t.effect])).toEqual([["fake_search", "read"], ["fake_create_page", "write"], ["fake_delete_page", "destructive"]]);
    // Not in the agent's scope: no tools.
    expect(await mcpSpecsFor(ctxFor([]))).toEqual([]);
    // Switched off: no tools, even when granted.
    await updateServer(s.id, { enabled: false });
    expect(await mcpSpecsFor(ctxFor([s.id]))).toEqual([]);
  });
});

describe("skills", () => {
  it("doesn't load a draft until it is published", async () => {
    const draft = await createSkill({ markdown: "---\nname: digest\ndescription: How to write a digest.\n---\n\n1. Lead with the news." });
    expect(draft.status).toBe("draft");
    expect((await skillsForScope(null)).map((r) => r.name)).not.toContain("digest");
    await setSkillStatus(draft.id, "published");
    expect((await skillsForScope(null)).map((r) => r.name)).toContain("digest");
    expect(await skillsForScope([])).toEqual([]);
  });

  it("offers save-as-skill once, only for a long, clean run the user started", async () => {
    const run = { status: "completed", origin: "user", routineId: null, parentRunId: null, tainted: false };
    const ok = Array.from({ length: 4 }, () => ({ status: "ok", name: "web_read" }));
    expect(qualifiesForSkillOffer(run, ok, false)).toBe(true);
    expect(qualifiesForSkillOffer(run, ok.slice(0, 2), false)).toBe(false);
    expect(qualifiesForSkillOffer({ ...run, tainted: true }, ok, false)).toBe(false);
    expect(qualifiesForSkillOffer({ ...run, routineId: "rtn_1" }, ok, false)).toBe(false);
    expect(qualifiesForSkillOffer({ ...run, parentRunId: "run_p" }, ok, false)).toBe(false);
    expect(qualifiesForSkillOffer(run, [...ok, { status: "denied", name: "x" }], false)).toBe(false);

    const d = db();
    await d.insert(schema.runs).values({ ...tenant(), id: "run_o", conversationId: "cv_o", channelId: "ch_o", agentId: "agt_o", configVersion: 1, initiatorUserId: LOCAL_ACTOR.userId, autonomy: "mostly", status: "completed" });
    for (let i = 0; i < 4; i++) {
      await d.insert(schema.toolCalls).values({ ...tenant(), id: `tc_o${i}`, runId: "run_o", workCardId: "wc_o", turn: 0, name: "web_read", summary: "Read", effect: "read", status: "ok" });
    }
    expect(await maybeOfferSkill("run_o")).toBe(true);
    expect(await maybeOfferSkill("run_o")).toBe(false);
    const posts = await d.select().from(schema.posts);
    expect(posts.filter((p) => p.attachments.some((a) => a.type === "skill_offer"))).toHaveLength(1);
  });
});
