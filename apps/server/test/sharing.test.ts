// Accounts phase 2: sharing agents for use only, people in channels, leaving. Two people (Alice, Bob)
// in one workspace and an outsider (Xavier) in another. A fake verifier stands in for Clerk; no
// network, model or Dev Server.
import { seedPackages } from "@innbot/connectors";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { db, initDb, schema } from "../src/db/client";
import { env } from "../src/env";
import { bus } from "../src/lib/bus";
import { decideRecipients } from "../src/lib/routing";
import { asSystem, withActor, type Actor } from "../src/lib/tenant";
import { createAgent } from "../src/services/agents";
import { createPost } from "../src/services/channels";
import { createConversation, createRun } from "../src/services/runs";
import { activate, runConnectorTool, saveDraft } from "../src/services/connectors";
import { readSecret, setSecret } from "../src/services/secrets";

const send = vi.hoisted(() => vi.fn(async (_p: unknown) => {}));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send }));

const A: Actor = { orgId: "ws_t", userId: "usr_ta", role: "owner" };
const B: Actor = { orgId: "ws_t", userId: "usr_tb", role: "member" };
const X: Actor = { orgId: "ws_x", userId: "usr_tx", role: "owner" };
const who: Record<string, Actor> = { a: A, b: B, x: X };

const app = createApp({
  authMode: "clerk",
  verify: async (req) => {
    const sub = req.headers.get("authorization")?.replace(/^Bearer /, "");
    return sub ? { sub, orgId: null, orgRole: null, orgSlug: null } : null;
  },
  resolve: async (c) => who[c.sub]!,
});
const call = async (as: "a" | "b" | "x", method: string, path: string, body?: unknown) => {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { authorization: `Bearer ${as}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as any };
};
let n = 0;
const say = (as: "a" | "b", channelId: string, text: string) => call(as, "POST", `/channels/${channelId}/messages`, { text, clientId: `c${++n}` });

/** Every live event published, with the channel it went to. */
const published: { channel: string; data: any }[] = [];
const sentTo = (userId: string, pred: (d: any) => boolean) => published.some((p) => p.channel.endsWith(`:${userId}`) && pred(p.data));

/** A model key for someone: their own provider row and secret. */
const giveModelKey = (a: Actor) =>
  withActor(a, async () => {
    await setSecret("ANTHROPIC_API_KEY", `sk-${a.userId}`);
    await db().insert(schema.providers).values({ orgId: a.orgId, userId: a.userId, id: "anthropic", kind: "anthropic", label: "Anthropic", secretName: "ANTHROPIC_API_KEY" });
  });

let analyst = { id: "", dmChannelId: "" };
const sendsAs = () => send.mock.calls.map((c) => (c[0] as { data: any }).data);

beforeAll(async () => {
  await initDb({ url: "memory://" });
  (env as { authMode: string }).authMode = "clerk"; // model keys per user: no env keys for anyone
  bus.setPublisher(async (channel, _topic, data) => void published.push({ channel, data }));
  await asSystem(async () => {
    await db().insert(schema.users).values([
      { id: "usr_ta", name: "Alice", email: "alice@t.test" },
      { id: "usr_tb", name: "Bob", email: "bob@t.test" },
      { id: "usr_tx", name: "Xavier", email: "x@x.test" },
    ]);
    await db().insert(schema.workspaces).values([{ id: "ws_t", clerkOrgId: "org_t", name: "Team" }, { id: "ws_x", clerkOrgId: "org_x", name: "Other" }]);
    await db().insert(schema.memberships).values([
      { workspaceId: "ws_t", userId: "usr_ta", role: "owner" },
      { workspaceId: "ws_t", userId: "usr_tb", role: "member" },
      { workspaceId: "ws_x", userId: "usr_tx", role: "owner" },
    ]);
  });
  for (const a of [A, B, X]) await withActor(a, () => createAgent({ name: "Home", isDefault: true }));
  analyst = (await withActor(A, () => createAgent({ name: "Analyst", config: { persona: "Alice's secret persona", autonomyCeiling: "full" } }))) as never;
  await withActor(A, () => db().insert(schema.memories).values({ orgId: "ws_t", userId: "usr_ta", id: "mem_a1", scope: "agent_private", agentId: analyst.id, text: "Alice's private fact" }));
});

afterAll(() => {
  (env as { authMode: string }).authMode = "none";
});

describe("sharing an agent", () => {
  it("is private by default; once shared, Bob can talk to it but never see its config or memory", async () => {
    expect((await call("b", "GET", `/agents/${analyst.id}`)).status).toBe(404);
    expect((await call("b", "GET", "/agents")).json.map((a: any) => a.id)).not.toContain(analyst.id);

    expect((await call("a", "PUT", `/agents/${analyst.id}/sharing`, { workspace: false, userIds: ["usr_tx"] })).status).toBe(400); // not in this workspace
    expect((await call("b", "PUT", `/agents/${analyst.id}/sharing`, { workspace: true, userIds: [] })).status).toBe(404); // owner only
    expect((await call("a", "PUT", `/agents/${analyst.id}/sharing`, { workspace: false, userIds: ["usr_tb"] })).json).toEqual({ workspace: false, userIds: ["usr_tb"] });

    const seen = await call("b", "GET", `/agents/${analyst.id}`);
    expect(seen.json).toMatchObject({ access: "use", ownerName: "Alice", name: "Analyst" });
    expect(JSON.stringify(seen.json)).not.toContain("secret persona");
    expect(seen.json.dmChannelId).not.toBe(analyst.dmChannelId); // Bob's own private DM with it
    for (const path of ["memory", "tools", "sharing", "recent-work"]) expect((await call("b", "GET", `/agents/${analyst.id}/${path}`)).status).toBe(404);
    expect((await call("b", "PATCH", `/agents/${analyst.id}`, { config: { persona: "pwned" } })).status).toBe(404);
    expect((await call("b", "POST", `/agents/${analyst.id}/archive`)).status).toBe(404);

    const mine = (await call("b", "GET", "/agents")).json.find((a: any) => a.id === analyst.id);
    expect(mine).toMatchObject({ access: "use", ownerName: "Alice", dmChannelId: seen.json.dmChannelId });
    expect((await call("a", "GET", "/agents")).json.find((a: any) => a.id === analyst.id)).toMatchObject({ access: "owner", shared: true });
    // Alice doesn't see Bob's DM; Bob doesn't see Alice's.
    expect((await call("a", "GET", `/channels/${seen.json.dmChannelId}/timeline`)).status).toBe(404);
    expect((await call("b", "GET", `/channels/${analyst.dmChannelId}/timeline`)).status).toBe(404);
  });

  it("Bob's run uses Bob's model key, ceiling, memory and connector credentials, never Alice's", async () => {
    const dm = (await call("b", "GET", `/agents/${analyst.id}`)).json.dmChannelId as string;
    await giveModelKey(A);
    send.mockClear();
    // Alice has a key; Bob doesn't, so his message can't run.
    const first = await say("b", dm, "What do you know?");
    expect(send).not.toHaveBeenCalled();
    const tl = (await call("b", "GET", `/channels/${dm}/timeline`)).json;
    expect(tl.posts.map((p: any) => p.text).join("\n")).toContain("No model is set up yet");
    expect(first.json.post.authorUserId).toBe("usr_tb");

    await giveModelKey(B);
    await withActor(B, async () => {
      const { updateSettings } = await import("../src/services/settings");
      await updateSettings({ globalAutonomy: "ask_first" });
    });
    await say("b", dm, "Try again");
    const data = sendsAs().at(-1);
    expect(data).toMatchObject({ actor: { orgId: "ws_t", initiatorUserId: "usr_tb" }, agentId: analyst.id, channelId: dm });
    const [run] = await asSystem(() => db().select().from(schema.runs).where(eq(schema.runs.id, data.runId)));
    expect(run).toMatchObject({ initiatorUserId: "usr_tb", autonomy: "ask_first" }); // the lower of Bob's and the agent's

    // What the run would read: Bob's key and memory scope, never Alice's.
    const { resolveProvider } = await import("../src/inngest/models");
    expect((await withActor(B, () => resolveProvider("anthropic")))?.apiKey).toBe("sk-usr_tb");
    const { loadRunCtx, buildSystem } = await import("../src/inngest/context");
    const system = await withActor(B, async () => buildSystem(await loadRunCtx({ data })));
    expect(system).toContain("Alice made you and shared you with Bob");
    expect(system).not.toContain("Alice's private fact");
    const memories = await withActor(B, () => db().select().from(schema.memories).where(and(eq(schema.memories.orgId, "ws_t"), eq(schema.memories.userId, "usr_tb"))));
    expect(memories).toEqual([]);

    // Alice's connector credential is hers: Bob's call asks for his own (request_secret), no fallback.
    const attio = seedPackages().find((p) => p.manifest.name === "attio")!;
    const pkg = await withActor(A, async () => {
      const { packageId, validation } = await saveDraft("new", attio.manifest, attio.files, null);
      await activate(packageId!, validation.hash!);
      await setSecret("ATTIO_API_KEY", "attio-alice");
      return { id: packageId!, hash: validation.hash! };
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
    const res = await withActor(B, () => runConnectorTool({ packageId: pkg.id, hash: pkg.hash, tool: "search_records", input: { query: "acme" }, mode: "call" }));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/ATTIO_API_KEY is not set/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(await withActor(B, () => readSecret("ATTIO_API_KEY"))).toBeNull();
  });
});

describe("people in channels", () => {
  it("with two people, agents answer only when @mentioned (a pure rule)", () => {
    const ch = { kind: "topic" as const, ownerAgentId: null, leadAgentId: "agt_lead", defaultAgentId: "agt_home", memberIds: ["agt_lead", "agt_x"], agentWakes: false, replyMode: "every" as const };
    const post = { from: "user" as const, authorAgentId: null, mentions: [], hops: 0, quotedAgentId: "agt_x" };
    expect(decideRecipients({ ...ch, people: 1 }, post, 0, [{ agentId: "agt_x", score: 3, reason: "" }]).wake).toHaveLength(1);
    expect(decideRecipients({ ...ch, people: 2 }, post, 0, [{ agentId: "agt_x", score: 3, reason: "" }]).wake).toEqual([]);
    expect(decideRecipients({ ...ch, people: 2 }, { ...post, mentions: ["agt_x"] }, 0).wake).toEqual([{ agentId: "agt_x", hops: 0 }]);
  });

  it("invites, mentions-only, @person notifications and live updates for every member", async () => {
    const made = await call("a", "POST", "/channels", { slug: "launch", title: "Launch" });
    const ch = made.json.id as string;
    send.mockClear();
    await say("a", ch, "Kicking off");
    expect(send).toHaveBeenCalledTimes(1); // just Alice here: her lead answers

    expect((await call("b", "GET", `/channels/${ch}/timeline`)).status).toBe(404);
    expect((await call("a", "POST", `/channels/${ch}/people`, { userIds: ["usr_tx"] })).status).toBe(400); // another workspace
    const invited = await call("a", "POST", `/channels/${ch}/people`, { userIds: ["usr_tb"] });
    expect(invited.json.memberUserIds).toEqual(["usr_ta", "usr_tb"]);
    expect((await call("b", "GET", "/channels")).json.map((c: any) => c.id)).toContain(ch);
    expect((await call("b", "PATCH", `/channels/${ch}`, { title: "Mine now" })).status).toBe(403);

    send.mockClear();
    published.length = 0;
    const plain = await say("b", ch, "Morning all");
    expect(plain.json).toMatchObject({ queuedFor: [], startedRuns: [] });
    expect(send).not.toHaveBeenCalled();
    await bus.flush();
    expect(sentTo("usr_ta", (d) => d.type === "post.created" && d.post.id === plain.json.post.id)).toBe(true); // Alice sees Bob's post live
    expect(sentTo("usr_tx", () => true)).toBe(false);

    // @alice notifies Alice and wakes nobody; @analyst (shared with Bob) runs as Bob.
    const ping = await say("b", ch, "@alice can you check this?");
    expect(ping.json.post.mentionUserIds).toEqual(["usr_ta"]);
    expect(send).not.toHaveBeenCalled();
    await bus.flush();
    expect(sentTo("usr_ta", (d) => d.type === "notify" && d.kind === "mention" && d.title === "Bob mentioned you in #launch")).toBe(true);

    await say("b", ch, "@analyst what changed?");
    expect(sendsAs().at(-1)).toMatchObject({ agentId: analyst.id, channelId: ch, actor: { initiatorUserId: "usr_tb" } });
    // Alice's private agent, even in the channel, isn't Bob's to wake.
    const strategist = await withActor(A, () => createAgent({ name: "Strategist" }));
    await call("a", "POST", `/channels/${ch}/members`, { agentIds: [strategist.id] });
    expect((await call("b", "POST", `/channels/${ch}/members`, { agentIds: [strategist.id] })).status).toBe(400);
    const directory = (await call("b", "GET", "/channels")).json.find((c: any) => c.id === ch).agentDirectory;
    expect(directory.map((a: any) => a.name)).toContain("Strategist"); // shown by name, not usable
    send.mockClear();
    await say("b", ch, "@strategist please");
    expect(send).not.toHaveBeenCalled();
    await say("a", ch, "@strategist please");
    expect(sendsAs().at(-1)).toMatchObject({ agentId: strategist.id, actor: { initiatorUserId: "usr_ta" } });

    // Unread is per person: Bob's own posts don't make the channel unread for him.
    await call("b", "POST", `/channels/${ch}/read`);
    await say("b", ch, "one more thing");
    expect((await call("b", "GET", "/channels")).json.find((c: any) => c.id === ch).unread).toBe(false);
    expect((await call("a", "GET", "/channels")).json.find((c: any) => c.id === ch).unread).toBe(true);
  });

  it("@person outside the channel is told, and agents never take a person's handle", async () => {
    const solo = (await call("a", "POST", "/channels", { slug: "solo", title: "Solo" })).json.id as string;
    published.length = 0;
    const ping = await say("a", solo, "@bob have a look");
    expect(ping.json.post.mentionUserIds).toEqual([]);
    await bus.flush();
    expect(sentTo("usr_tb", (d) => d.type === "notify")).toBe(false);
    const tl = (await call("a", "GET", `/channels/${solo}/timeline`)).json;
    expect(tl.posts.at(-1)).toMatchObject({ kind: "system", text: expect.stringMatching(/^Bob isn't in this channel, so they weren't notified/) });

    const bobBot = await withActor(A, () => createAgent({ name: "Bob" }));
    expect(bobBot.slug).toBe("bob-2");
    expect((await call("a", "GET", "/people")).json.map((p: any) => p.handle)).toEqual(["alice", "bob"]);
  });
});

describe("leaving", () => {
  it("archives the member's agents, routines and files, deletes their secrets and takes them out of channels", async () => {
    const bobs = await withActor(B, () => createAgent({ name: "Bob's helper" }));
    await call("b", "PUT", `/agents/${bobs.id}/sharing`, { workspace: true, userIds: [] });
    expect((await call("a", "GET", "/agents")).json.map((a: any) => a.id)).toContain(bobs.id);
    await withActor(B, () =>
      db().insert(schema.files).values({ orgId: "ws_t", id: "file_b1", name: "notes.txt", mime: "text/plain", size: 1, kind: "text", status: "ready", ownerUserId: "usr_tb", sha256: "x", blobKey: "k" }),
    );

    expect((await call("b", "POST", "/members/usr_ta/remove")).status).toBe(403); // not an admin
    const out = await call("a", "POST", "/members/usr_tb/remove");
    expect(out.json).toMatchObject({ ok: true, agents: 2, files: 1, channels: 1 });
    expect(out.json.secrets).toBeGreaterThanOrEqual(1);

    const [agent] = await asSystem(() => db().select().from(schema.agents).where(eq(schema.agents.id, bobs.id)));
    expect(agent?.archived).toBe(true);
    expect((await call("a", "GET", "/agents")).json.map((a: any) => a.id)).not.toContain(bobs.id);
    expect(await withActor(B, () => readSecret("ANTHROPIC_API_KEY"))).toBeNull();
    const [file] = await asSystem(() => db().select().from(schema.files).where(eq(schema.files.id, "file_b1")));
    expect(file?.archivedAt).not.toBeNull();
    const launch = (await call("a", "GET", "/channels")).json.find((c: any) => c.slug === "launch");
    expect(launch.memberUserIds).toEqual(["usr_ta"]);
    expect((await call("a", "GET", "/people")).json.map((p: any) => p.name)).toEqual(["Alice"]);
  });
});

describe("tenant isolation", () => {
  it("shared with the whole workspace still means nothing to another workspace", async () => {
    await call("a", "PUT", `/agents/${analyst.id}/sharing`, { workspace: true, userIds: [] });
    expect((await call("x", "GET", `/agents/${analyst.id}`)).status).toBe(404);
    expect((await call("x", "GET", "/agents")).json.map((a: any) => a.id)).not.toContain(analyst.id);
    expect((await call("x", "GET", "/people")).json.map((p: any) => p.name)).toEqual(["Xavier"]);
    const launch = (await call("a", "GET", "/channels")).json.find((c: any) => c.slug === "launch");
    expect((await call("x", "GET", `/channels/${launch.id}/timeline`)).status).toBe(404);
    expect((await call("x", "POST", `/channels/${launch.id}/people`, { userIds: ["usr_tx"] })).status).toBe(404);
  });
});

describe("a delegated conversation", () => {
  it("opens from the fan-out line for its owner, and for no one else", async () => {
    const scout = await withActor(A, () => createAgent({ name: "Scout" }));
    const convId = await withActor(A, async () => {
      const conv = await createConversation({ channelId: scout.dmChannelId!, agentId: scout.id, kind: "delegate", label: scout.slug });
      await createRun({ conversationId: conv.id, channelId: scout.dmChannelId!, agentId: scout.id, origin: "delegate" });
      await createPost({ channelId: scout.dmChannelId!, conversationId: conv.id, kind: "agent", authorAgentId: scout.id, text: "Found three threads." });
      return conv.id;
    });
    const seen = await call("a", "GET", `/conversations/${convId}`);
    expect(seen.status).toBe(200);
    expect(seen.json).toMatchObject({ title: "scout/scout", agentId: scout.id, posts: [{ text: "Found three threads." }] });
    expect(seen.json.activeRunId).toBeTruthy();
    expect((await call("b", "GET", `/conversations/${convId}`)).status).toBe(404);
  });
});
