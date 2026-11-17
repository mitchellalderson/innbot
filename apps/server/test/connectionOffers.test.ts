// offer_connection and the always-allowed list: the critical paths only, on an in-memory DB.
import { beforeAll, describe, expect, it, vi } from "vitest";

const startAgentWork = vi.hoisted(() => vi.fn(async () => ({ runId: "run_x", queued: false })));
vi.mock("../src/services/dispatch", () => ({ startAgentWork }));

import { db, initDb, schema } from "../src/db/client";
import { tenant } from "../src/db/scope";
import { me } from "../src/lib/tenant";
import { answerConnectionOffer, appKey, offerConnection, pickRoute } from "../src/services/connectionOffers";
import { listGrants, revokeGrant } from "../src/services/grants";

const base = { reason: "To read your inbox", agentId: "agt_t", agentName: "Scout", channelId: "ch_t", conversationId: "conv_t", runId: "run_t" };

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

describe("offer_connection", () => {
  it("routes to Composio only when the agent has it", () => {
    expect(pickRoute(["composio", "hackernews"])).toBe("composio");
    expect(pickRoute(["hackernews"])).toBe("build");
    expect(appKey("Google Sheets")).toBe("googlesheets");
  });

  it("offers once per app per conversation", async () => {
    const first = await offerConnection({ ...base, app: "Linear", agentConnectors: [] });
    expect(first?.route).toBe("build");
    expect(await offerConnection({ ...base, app: "linear ", agentConnectors: [] })).toBeNull();
    expect(await offerConnection({ ...base, app: "Linear", conversationId: "conv_other", agentConnectors: [] })).not.toBeNull();
    const posts = await db().select().from(schema.posts);
    expect(posts.filter((p) => p.attachments.some((a) => a.type === "connection_offer"))).toHaveLength(2);
  });

  it("dismissing ends it; Composio isn't offered without it; build goes back to the agent", async () => {
    const a = (await offerConnection({ ...base, app: "Notion", agentConnectors: [] }))!;
    await expect(answerConnectionOffer(a.id, "composio")).rejects.toMatchObject({ status: 400 });
    expect((await answerConnectionOffer(a.id, "build")).status).toBe("accepted");
    expect(startAgentWork).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "conv_t", text: expect.stringContaining("connector_draft") }));
    // A second answer returns the first one.
    expect((await answerConnectionOffer(a.id, "dismiss")).choice).toBe("build");
    const b = (await offerConnection({ ...base, app: "Gmail", agentConnectors: ["composio"] }))!;
    expect((await answerConnectionOffer(b.id, "dismiss")).status).toBe("dismissed");
  });
});

describe("always-allowed list", () => {
  it("lists your always grants and revokes them", async () => {
    await db().insert(schema.grants).values({ ...tenant(), id: "grt_1", grantedByUserId: me(), scope: "always", scopeRef: null, agentId: "agt_t", tool: "connector_call", account: "default", host: "slack.com", inputHash: "", target: "connector:slack/post_message" });
    await db().insert(schema.grants).values({ ...tenant(), id: "grt_2", grantedByUserId: me(), scope: "run", scopeRef: "run_t", agentId: "agt_t", tool: "x", inputHash: "h" });
    const list = await listGrants();
    expect(list.map((g) => [g.id, g.covers, g.learned])).toEqual([["grt_1", "slack.post_message", true]]);
    expect(await revokeGrant("grt_1")).toBe(true);
    expect(await revokeGrant("grt_1")).toBe(false);
    expect(await listGrants()).toEqual([]);
  });
});

describe("relevance roster", () => {
  it("uses the description, else a stored role summary, never the persona", async () => {
    const { channelRoster } = await import("../src/services/router");
    const { roleHash } = await import("../src/services/roleSummary");
    const role = "Greet the user warmly. You are Scout. LinkedIn is now out of scope.";
    const agent = (id: string, extra: object) => ({ ...tenant(), id, ownerUserId: me(), slug: id, name: id, avatar: { seed: id, color: "#000" }, dmChannelId: `dm_${id}`, configVersion: 1, ...extra });
    await db().insert(schema.agents).values([
      agent("ag_desc", { description: "Social listening: what people say about us" }),
      agent("ag_sum", { roleSummary: "Tracks competitors' pricing and launches", roleSummaryHash: roleHash(role) }),
    ] as never);
    await db().insert(schema.agentConfigVersions).values(["ag_desc", "ag_sum"].map((agentId) => ({ ...tenant(), agentId, version: 1, config: { role } })) as never);
    const r = await channelRoster(["ag_desc", "ag_sum"]);
    expect(Object.fromEntries(r.map((x) => [x.id, x.about]))).toEqual({ ag_desc: "Social listening: what people say about us", ag_sum: "Tracks competitors' pricing and launches" });
  });
});
