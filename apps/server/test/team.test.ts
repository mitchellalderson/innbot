// One team per workspace: the starter agents, #marketing and the living docs belong to the workspace.
// Alice (owner) and Bob (member) share them, each with their own DM; only admins change them; what
// agents learn in the team channel is team memory, what Bob says in his DM stays his. Earlier installs
// seeded a copy per person: those fold into one team. No network, model or Dev Server.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db, initDb, schema } from "../src/db/client";
import { inWs, seenRoutines } from "../src/db/scope";
import { getRoutineRow } from "../src/services/routines";
import { withActor, type Actor } from "../src/lib/tenant";
import { createAgent, defaultAgentRow, dmChannelFor, getAgent, getAgentRow, listAgentRows, mentionableAgents, updateAgentConfig } from "../src/services/agents";
import { parseMentions } from "../src/lib/routing";
import { personalChiefs } from "../src/seed/chiefs";
import { createPost } from "../src/services/channels";
import { getChannel, listChannels } from "../src/services/channels";
import { saveFacts } from "../src/services/memorySweep";
import { getDocRow } from "../src/services/docs";
import { adoptTeam } from "../src/seed/adoptTeam";
import { seed } from "../src/seed/seed";
import { createApp } from "../src/app";
import { activate, saveDraft } from "../src/services/connectors";
import { readSecret, setSecret } from "../src/services/secrets";
import { getWorkspaceContext, setWorkspaceContext } from "../src/services/workspaceContext";

const app = createApp({
  authMode: "clerk",
  verify: async (req) => {
    const sub = req.headers.get("authorization")?.replace(/^Bearer /, "");
    return sub ? { sub, orgId: null, orgRole: null, orgSlug: null } : null;
  },
  resolve: async (c) => (c.sub === "a" ? A : B),
});
const removeAgents = async (as: "a" | "b", channelId: string, agentIds: string[]) => {
  const res = await app.request(`/api/channels/${channelId}/members/remove`, {
    method: "POST",
    headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
    body: JSON.stringify({ agentIds }),
  });
  return { status: res.status, json: (await res.json()) as any };
};

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

const A: Actor = { orgId: "ws_team", userId: "usr_alice", role: "owner" };
const B: Actor = { orgId: "ws_team", userId: "usr_bob", role: "member" };

const scoutOf = (a: Actor) => withActor(a, async () => (await listAgentRows()).find((r) => r.slug === "scout" && !r.archived)!);
const marketingOf = (a: Actor) => withActor(a, async () => (await listChannels()).find((c) => c.slug === "marketing")!);

beforeAll(async () => {
  await initDb({ url: "memory://" });
  for (const [a, at] of [[A, 1], [B, 2]] as const) {
    await db().insert(schema.memberships).values({ workspaceId: a.orgId, userId: a.userId, role: a.role, createdAt: new Date(2026, 0, at) });
  }
  await withActor(A, () => seed());
  await withActor(B, () => seed());
});

describe("the team", () => {
  it("is seeded once: everyone uses the same agents and #marketing, each with their own DM", async () => {
    const [sa, sb] = [await scoutOf(A), await scoutOf(B)];
    expect(sa.id).toBe(sb.id);
    expect(sa.dmChannelId).not.toBe(sb.dmChannelId);
    const all = await withActor(A, () => db().select().from(schema.agents).where(inWs(schema.agents, eq(schema.agents.slug, "scout"))));
    expect(all).toHaveLength(1);

    const [ma, mb] = [await marketingOf(A), await marketingOf(B)];
    expect(ma.id).toBe(mb.id);
    expect(ma.team).toBe(true);
    expect(ma.memberUserIds).toEqual(["usr_alice", "usr_bob"]);

  });

  it("gives each person their own Chief of Staff: their Home, their @chief, both in #marketing", async () => {
    const [ha, hb] = [await withActor(A, defaultAgentRow), await withActor(B, defaultAgentRow)];
    expect(ha!.id).not.toBe(hb!.id);
    expect([ha!.ownerUserId, hb!.ownerUserId]).toEqual(["usr_alice", "usr_bob"]);
    expect((await withActor(B, () => getChannel(hb!.dmChannelId)))?.kind).toBe("home");
    // "@chief" means your own; Bob can't wake Alice's.
    expect(await withActor(B, async () => parseMentions("@chief plan the week", await mentionableAgents()))).toEqual([hb!.id]);
    expect(await withActor(B, () => getAgentRow(ha!.id))).toBeNull();
    // Both sit in #marketing; Bob sees Alice's as hers.
    const m = await marketingOf(B);
    expect(m.memberAgentIds).toEqual(expect.arrayContaining([ha!.id, hb!.id]));
    expect(m.agentDirectory?.find((x) => x.id === ha!.id)?.ownerName).toBeTruthy();
  });

  it("only admins change a team agent; a personal agent can't take a team handle", async () => {
    const scout = await scoutOf(A);
    expect(await withActor(B, () => updateAgentConfig(scout.id, { persona: "Bob's edit" }))).toBeNull();
    expect((await withActor(B, () => getAgent(scout.id)))?.access).toBe("use");
    expect((await withActor(A, () => updateAgentConfig(scout.id, { persona: "Alice's edit" })))?.config.persona).toBe("Alice's edit");
    const mine = await withActor(B, () => createAgent({ name: "Scout" }));
    expect(mine.slug).toBe("scout-2");
  });

  it("keeps what Bob says in his DM his, and shares what's learned in #marketing", async () => {
    const scout = await scoutOf(B);
    const agent = { id: scout.id, name: scout.name, slug: scout.slug };
    const marketing = await marketingOf(B);
    await withActor(B, async () => {
      await saveFacts([{ text: "Bob prefers weekly digests.", about: "work" }], { agent, memoryMode: "private", channelId: scout.dmChannelId, runId: null, tainted: false, quiet: true });
      await saveFacts([{ text: "Restate is our main competitor.", about: "work" }], { agent, memoryMode: "private", channelId: marketing.id, runId: null, tainted: false, quiet: true });
    });
    const owners = await withActor(A, () => db().select().from(schema.memories).where(inWs(schema.memories, eq(schema.memories.agentId, scout.id))));
    expect(owners.map((m) => [m.text, m.userId]).sort()).toEqual([
      ["Bob prefers weekly digests.", "usr_bob"],
      ["Restate is our main competitor.", "team"],
    ]);
  });

  it("shows the team's routines to everyone; only the owner changes them", async () => {
    const own = await withActor(A, () => db().select().from(schema.routines).where(seenRoutines(schema.routines)));
    const seenByBob = await withActor(B, () => db().select().from(schema.routines).where(seenRoutines(schema.routines)));
    expect(own.length).toBeGreaterThan(0);
    expect(seenByBob.map((r) => r.id).sort()).toEqual(own.map((r) => r.id).sort());
    expect(await withActor(B, () => getRoutineRow(own[0]!.id))).toBeNull();
  });

  it("removes several agents from a channel at once; never the lead; members only their own", async () => {
    const m = await marketingOf(A);
    const others = m.memberAgentIds.filter((id) => id !== m.leadAgentId);
    expect((await removeAgents("b", m.id, [others[0]!])).status).toBe(403); // Bob isn't an admin
    expect((await removeAgents("a", m.id, [m.leadAgentId!])).status).toBe(400);
    const out = await removeAgents("a", m.id, others.slice(0, 2));
    expect(out.status).toBe(200);
    expect(out.json.memberAgentIds).toHaveLength(m.memberAgentIds.length - 2);

    // Adding them back at once posts one note for both.
    const res = await app.request(`/api/channels/${m.id}/members`, {
      method: "POST",
      headers: { authorization: "Bearer a", "content-type": "application/json" },
      body: JSON.stringify({ agentIds: others.slice(0, 2) }),
    });
    expect(((await res.json()) as any).memberAgentIds).toHaveLength(m.memberAgentIds.length);
    const notes = await withActor(A, () => db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.channelId, m.id), eq(schema.posts.kind, "system"))));
    expect(notes.filter((n) => / and .* joined$/.test(n.text))).toHaveLength(1);
  });

  it("a message that tags only a person wakes no agent, even in a team channel", async () => {
    await db().insert(schema.users).values([{ id: "usr_alice", name: "Alice" }, { id: "usr_bob", name: "Bob" }]).onConflictDoNothing();
    const { send } = await import("../src/inngest/client");
    const m = await marketingOf(A);
    const say = async (text: string) => {
      const res = await app.request(`/api/channels/${m.id}/messages`, {
        method: "POST",
        headers: { authorization: "Bearer a", "content-type": "application/json" },
        body: JSON.stringify({ text, clientId: `t-${text}` }),
      });
      return (await res.json()) as any;
    };
    vi.mocked(send).mockClear();
    const ping = await say("@bob no one on HN is talking about us");
    expect(ping.post.mentionUserIds).toEqual(["usr_bob"]);
    expect(ping).toMatchObject({ queuedFor: [], startedRuns: [] });
    expect(send).not.toHaveBeenCalled();
    const notes = await withActor(A, () => db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.channelId, m.id), eq(schema.posts.kind, "system"))));
    expect(notes.filter((n) => n.id > ping.post.id)).toEqual([]); // no "Sent to …" or "No reply" note
  });

  it("has one Positioning brief", async () => {
    const [da, db_] = [await withActor(A, () => getDocRow("positioning-brief")), await withActor(B, () => getDocRow("positioning-brief"))];
    expect(da!.id).toBe(db_!.id);
  });
});

describe("folding per-person copies", () => {
  const C: Actor = { orgId: "ws_old", userId: "usr_carol", role: "owner" };
  const D: Actor = { orgId: "ws_old", userId: "usr_dan", role: "member" };

  it("keeps the earliest copy as the team's and re-points the others' DMs to it", async () => {
    const carol = await withActor(C, () => createAgent({ name: "Scout", slug: "scout", starter: "social-listener" }));
    const dan = await withActor(D, () => createAgent({ name: "Scout", slug: "scout", starter: "social-listener" }));
    const out = await withActor(C, () => adoptTeam({ slugs: ["scout"], channelSlug: "marketing", docSlugs: [], seededRoutineNames: [] }));
    expect(out).toEqual({ adopted: 1, folded: 1 });

    const rows = await withActor(C, () => db().select().from(schema.agents).where(inWs(schema.agents, eq(schema.agents.slug, "scout"))));
    expect(rows.find((r) => r.id === carol.id)).toMatchObject({ ownerUserId: "team", archived: false });
    expect(rows.find((r) => r.id === dan.id)).toMatchObject({ archived: true });
    // Dan's conversation with his copy is now his DM with the team's Scout.
    const team = await withActor(D, () => getAgent(carol.id));
    expect(team?.dmChannelId).toBe(dan.dmChannelId);
    // Running it again changes nothing.
    expect(await withActor(C, () => adoptTeam({ slugs: ["scout"], channelSlug: "marketing", docSlugs: [], seededRoutineNames: [] }))).toEqual({ adopted: 0, folded: 0 });
  });
});

describe("splitting a shared Chief", () => {
  const E: Actor = { orgId: "ws_shared", userId: "usr_erin", role: "owner" };
  const F: Actor = { orgId: "ws_shared", userId: "usr_finn", role: "member" };

  it("keeps the shared Chief for the earliest admin and gives everyone else their own, with their Home", async () => {
    for (const [a, at] of [[E, 1], [F, 2]] as const) {
      await db().insert(schema.memberships).values({ workspaceId: a.orgId, userId: a.userId, role: a.role, createdAt: new Date(2026, 0, at) });
    }
    // How it was: one team Chief; Finn's Home is his DM with it, with a post, a note, and a team note.
    const shared = await withActor(E, () => createAgent({ team: true, name: "Chief of Staff", slug: "chief", isDefault: true }));
    const finnHome = await withActor(F, async () => dmChannelFor((await getAgentRow(shared.id))!));
    await withActor(F, async () => {
      await createPost({ channelId: finnHome, kind: "agent", text: "Morning, Finn.", authorAgentId: shared.id });
      await db().insert(schema.memories).values({ orgId: F.orgId, userId: F.userId, id: "mem_finn", scope: "agent_private", agentId: shared.id, text: "Finn runs launches." });
      await db().insert(schema.memories).values({ orgId: F.orgId, userId: "team", id: "mem_team", scope: "agent_private", agentId: shared.id, text: "We sell to platform teams." });
    });

    expect(await withActor(E, personalChiefs)).toEqual({ split: 1 });
    const erins = await withActor(E, defaultAgentRow);
    const finns = await withActor(F, defaultAgentRow);
    expect(erins!.id).toBe(shared.id);
    expect(erins!.ownerUserId).toBe("usr_erin");
    expect(finns!.ownerUserId).toBe("usr_finn");
    expect(finns!.dmChannelId).toBe(finnHome);
    const posts = await withActor(F, () => db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.channelId, finnHome))));
    expect(posts.map((p) => p.authorAgentId)).toEqual([finns!.id]);
    const notes = await withActor(F, () => db().select().from(schema.memories).where(inWs(schema.memories, eq(schema.memories.agentId, finns!.id))));
    expect(notes.map((n) => [n.text, n.userId]).sort()).toEqual([
      ["Finn runs launches.", "usr_finn"],
      ["We sell to platform teams.", "usr_finn"],
    ]);
    // Running it again changes nothing.
    expect(await withActor(E, personalChiefs)).toEqual({ split: 0 });
  });
});

describe("the workspace", () => {
  it("has one note about what it's for: admins write it, everyone reads it", async () => {
    await expect(withActor(B, () => setWorkspaceContext("Bob's take"))).rejects.toThrow(/owner or admin/);
    await withActor(A, () => setWorkspaceContext("We work at Inngest. This workspace markets Inngest."));
    expect((await withActor(B, getWorkspaceContext))?.text).toBe("We work at Inngest. This workspace markets Inngest.");
  });

  it("shares a connector's OAuth app; each person's sign-in stays theirs", async () => {
    const manifest = {
      name: "xdemo", title: "X demo", description: "", hosts: ["api.x.com"],
      credentials: [{ name: "X_OAUTH", attach: { type: "oauth", grant: "authorization_code", authorizeUrl: "https://x.com/i/oauth2/authorize", tokenUrl: "https://api.x.com/2/oauth2/token", scopes: [], clientIdSecret: "X_CLIENT_ID", clientSecretSecret: "X_CLIENT_SECRET" } }],
      rateLimit: { requests: 10, perSeconds: 1 }, limits: { timeoutMs: 5000, memoryMb: 32, maxResponseBytes: 100000 },
      tools: [{ name: "me", description: "", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: {} }], watches: [],
    };
    await withActor(A, async () => {
      const { packageId, validation } = await saveDraft("new", manifest as never, { "tools/me.lua": "return function() return {} end" }, null);
      await activate(packageId!, validation.hash!);
      await setSecret("X_CLIENT_ID", "client-123");
      await setSecret("X_OAUTH__OAUTH", JSON.stringify({ access_token: "alice-token" }));
    });
    expect(await withActor(B, () => readSecret("X_CLIENT_ID"))).toBe("client-123");
    expect(await withActor(B, () => readSecret("X_OAUTH__OAUTH"))).toBeNull();
  });
});
