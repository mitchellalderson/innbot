// Accounts phase 1: auth, tenant isolation, the adoption migration, AAD-bound secrets, live tokens.
// A fake verifier stands in for Clerk: no network.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { Hono } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db, initDb, schema } from "../src/db/client";
import { liveApi } from "../src/api/live";
import { createApp } from "../src/app";
import { authMiddleware, type Claims, type Verifier } from "../src/lib/auth";
import { encryptLegacy } from "../src/lib/crypto";
import { readLedger } from "../src/lib/ledger";
import { asSystem, NoActorError, withActor, type Actor } from "../src/lib/tenant";
import { clearAccountCache, resolveActorFrom } from "../src/services/accounts";
import { createAgent, getAgentRow } from "../src/services/agents";
import { readSecret, reencryptLegacySecrets, setSecret } from "../src/services/secrets";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

const A: Actor = { orgId: "ws_a", userId: "usr_a", role: "owner" };
const B: Actor = { orgId: "ws_b", userId: "usr_b", role: "owner" };

/** "Bearer <sub>[|<orgId>|<role>]" stands in for a Clerk session token. */
const fakeVerify: Verifier = async (req) => {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return null;
  const [sub, orgId, orgRole] = token.split("|");
  return { sub: sub!, orgId: orgId || null, orgRole: orgRole || null, orgSlug: null } satisfies Claims;
};

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

describe("auth middleware", () => {
  it("none mode runs every request as the local owner; clerk mode needs a valid session", async () => {
    const seen: (string | null)[] = [];
    const resolve = vi.fn(async (c: Claims): Promise<Actor> => ({ orgId: `ws_${c.orgId ?? "personal"}`, userId: `usr_${c.sub}`, role: "member" }));
    const route = (mode: "none" | "clerk") => {
      return new Hono()
        .use("*", authMiddleware({ mode, verify: fakeVerify, resolve, isPublic: (p) => p === "/health" }))
        .get("/whoami", async (c) => {
          // The actor is in context for everything the handler awaits, not just c.var.
          await new Promise((r) => setTimeout(r, 1));
          const { me, ws } = await import("../src/lib/tenant");
          seen.push(`${ws()}/${me()}`);
          return c.json(c.var.actor);
        })
        .get("/health", (c) => c.text("ok"));
    };
    expect(await (await route("none").request("/whoami")).json()).toMatchObject({ orgId: "ws_local", userId: "usr_local" });
    const clerk = route("clerk");
    expect((await clerk.request("/whoami")).status).toBe(401);
    expect((await clerk.request("/health")).status).toBe(200);
    const ok = await clerk.request("/whoami", { headers: { authorization: "Bearer u1|org1|org:admin" } });
    expect(await ok.json()).toMatchObject({ orgId: "ws_org1", userId: "usr_u1" });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["ws_local/usr_local", "ws_org1/usr_u1"]);
  });
});

describe("tenant scoping", () => {
  it("refuses a cross-workspace read, through services and through the API", async () => {
    const agent = await withActor(A, () => createAgent({ name: "Private" }));
    expect((await withActor(A, () => getAgentRow(agent.id)))?.id).toBe(agent.id);
    expect(await withActor(B, () => getAgentRow(agent.id))).toBeNull();
    // Same workspace, another member: owner-private in phase 1.
    expect(await withActor({ ...A, userId: "usr_a2" }, () => getAgentRow(agent.id))).toBeNull();

    const app = createApp({ authMode: "clerk", verify: fakeVerify, resolve: async (c) => (c.sub === "a" ? A : B) });
    expect((await app.request(`/api/agents/${agent.id}`, { headers: { authorization: "Bearer a" } })).status).toBe(200);
    expect((await app.request(`/api/agents/${agent.id}`, { headers: { authorization: "Bearer b" } })).status).toBe(404);
    expect((await app.request(`/api/agents/${agent.id}`)).status).toBe(401);
  });

  it("fails closed with no actor in context", async () => {
    const { setTestActor, LOCAL_ACTOR } = await import("../src/lib/tenant");
    setTestActor(null);
    try {
      await expect(getAgentRow("agt_x")).rejects.toBeInstanceOf(NoActorError);
    } finally {
      setTestActor(LOCAL_ACTOR);
    }
  });
});

describe("unread", () => {
  it("is per user: A reading a channel doesn't clear it for B", async () => {
    const { createPost } = await import("../src/services/channels");
    const { unreadChannels } = await import("../src/services/agents");
    const { markRead } = await import("../src/services/channelReads");
    const agent = await withActor(A, () => createAgent({ name: "Unread check" }));
    await withActor(A, () => createPost({ channelId: agent.dmChannelId!, kind: "agent", authorAgentId: agent.id, text: "Hello" }));
    const A2: Actor = { ...A, userId: "usr_a2" }; // same workspace, another member (a shared channel in phase 2)
    const dm = agent.dmChannelId!;
    expect((await withActor(A, () => unreadChannels([dm]))).has(dm)).toBe(true);
    expect((await withActor(A2, () => unreadChannels([dm]))).has(dm)).toBe(true);
    await withActor(A, () => markRead(dm));
    expect((await withActor(A, () => unreadChannels([dm]))).has(dm)).toBe(false);
    expect((await withActor(A2, () => unreadChannels([dm]))).has(dm)).toBe(true);
  });
});

describe("secrets bound to their row", () => {
  it("refuses a ciphertext swapped into another user's or name's row", async () => {
    await withActor(A, () => setSecret("API_KEY", "sk-alice-1234"));
    await withActor(B, () => setSecret("API_KEY", "sk-bob-5678"));
    await withActor(A, () => setSecret("OTHER_KEY", "sk-other-0000"));
    expect(await withActor(A, () => readSecret("API_KEY"))).toBe("sk-alice-1234");

    const t = schema.secrets;
    const [alice] = await asSystem(() => db().select().from(t).where(and(eq(t.ownerUserId, "usr_a"), eq(t.name, "API_KEY"))));
    // Someone with DB access copies Alice's ciphertext into Bob's row, then into Alice's other name.
    await asSystem(() => db().update(t).set({ ciphertext: alice!.ciphertext }).where(eq(t.ownerUserId, "usr_b")));
    expect(await withActor(B, () => readSecret("API_KEY"))).toBeNull();
    await asSystem(() => db().update(t).set({ ciphertext: alice!.ciphertext }).where(eq(t.name, "OTHER_KEY")));
    expect(await withActor(A, () => readSecret("OTHER_KEY"))).toBeNull();
    expect(alice!.ciphertext.startsWith("v2:k0:")).toBe(true);
  });
});

describe("live tokens", () => {
  it("issue only for the signed-in user's own channel", async () => {
    const issue = vi.fn(async () => ({ key: "jwt", apiBaseUrl: null }));
    const live = liveApi(issue, (who) => `innbot:test:${who.orgId}:${who.userId}`);
    const app = new Hono()
      .use("*", authMiddleware({ mode: "clerk", verify: fakeVerify, resolve: async (c) => (c.sub === "a" ? A : B) }))
      .route("/", live);
    expect((await app.request("/live/token?channel=innbot:test:ws_a:usr_a")).status).toBe(401);
    const asB = await app.request("/live/token?channel=innbot:test:ws_a:usr_a", { headers: { authorization: "Bearer b" } });
    expect(await asB.json()).toMatchObject({ channel: "innbot:test:ws_b:usr_b" });
    expect(issue).toHaveBeenLastCalledWith("innbot:test:ws_b:usr_b", expect.any(Array));
  });
});

describe("adoption migration", () => {
  it("puts existing data in the local workspace, keeps the ledger intact, and the first sign-in claims it", async () => {
    // A database as it was before accounts: migrations up to 0008, then some data.
    const folder = fileURLToPath(new URL("../drizzle", import.meta.url));
    const old = mkdtempSync(join(tmpdir(), "innbot-mig-"));
    cpSync(folder, old, { recursive: true });
    const journal = JSON.parse(readFileSync(join(old, "meta/_journal.json"), "utf8"));
    journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0009");
    writeFileSync(join(old, "meta/_journal.json"), JSON.stringify(journal));
    const client = new PGlite();
    const d = drizzle(client);
    await migrate(d, { migrationsFolder: old });
    const { hashEntry, GENESIS } = await import("../src/lib/ledger");
    const body = { seq: 1, id: "led_1", kind: "agent", summary: "Agent created", actor: "user", ref: null, data: null, createdAt: "2026-11-01T00:00:00.000Z" };
    await d.execute(sql`insert into agents (id, slug, name, avatar, dm_channel_id) values ('agt_1', 'scout', 'Scout', '{"seed":"s","color":"c"}', 'chn_1')`);
    await d.execute(sql`insert into files (id, name, mime, size, kind, status, owner_user_id, sha256, blob_key) values ('f_1', 'a.txt', 'text/plain', 1, 'text', 'ready', 'local', 'abc', 'users/local/abc')`);
    await d.execute(sql`insert into settings (id, value) values (1, '{"timezone":"Europe/London"}')`);
    await d.execute(sql`insert into secrets (name, ciphertext) values ('X_KEY', ${encryptLegacy("sk-old-9999")})`);
    await d.execute(sql`insert into ledger (seq, id, kind, summary, actor, ref, data, prev_hash, hash, created_at) values (1, 'led_1', 'agent', 'Agent created', 'user', null, null, ${GENESIS}, ${hashEntry(GENESIS, body)}, ${body.createdAt})`);

    // Upgrade with the real migrations, then boot steps.
    await asSystem(() => migrate(d, { migrationsFolder: folder }));
    const { setDbForTests } = await import("../src/db/client");
    setDbForTests(drizzle(client, { schema }) as never);
    expect(await reencryptLegacySecrets()).toBe(1);

    const local: Actor = { orgId: "ws_local", userId: "usr_local", role: "owner" };
    expect((await withActor(local, () => getAgentRow("agt_1")))?.name).toBe("Scout");
    const [file] = await asSystem(() => db().select().from(schema.files));
    expect(file).toMatchObject({ orgId: "ws_local", ownerUserId: "usr_local", blobKey: "users/local/abc" });
    expect(await withActor(local, () => readSecret("X_KEY"))).toBe("sk-old-9999");
    const settings = await asSystem(() => db().select().from(schema.settings));
    expect(settings[0]).toMatchObject({ orgId: "ws_local", userId: "usr_local", value: { timezone: "Europe/London" } });

    // First Clerk sign-in claims usr_local / ws_local; the second user gets a fresh workspace and onboarding.
    clearAccountCache();
    const onboard = vi.fn(async () => {});
    const user = async (id: string) => (id === "user_first" ? { email: "mitch@t.test", name: "Mitch", imageUrl: null } : null);
    const resolve = resolveActorFrom({ onboard, profiles: { user } });
    expect(await resolve({ sub: "user_first", orgId: null, orgRole: null, orgSlug: null })).toEqual(local);
    // The claim takes the person's own name, not the local placeholder "You".
    const [me] = await asSystem(() => db().select().from(schema.users).where(eq(schema.users.id, "usr_local")));
    expect(me).toMatchObject({ name: "Mitch", email: "mitch@t.test" });
    expect(onboard).not.toHaveBeenCalled(); // ws_local was already seeded
    const second = await resolve({ sub: "user_second", orgId: null, orgRole: null, orgSlug: null });
    expect(second.userId).not.toBe("usr_local");
    expect(second.orgId).not.toBe("ws_local");
    expect(onboard).toHaveBeenCalledTimes(1);
    clearAccountCache();
    expect(await resolve({ sub: "user_second", orgId: null, orgRole: null, orgSlug: null })).toEqual(second); // no second claim
    expect(onboard).toHaveBeenCalledTimes(1);

    const ledger = await withActor(local, () => readLedger());
    expect(ledger.intact).toBe(true);
    expect(ledger.entries.map((e) => e.kind)).toEqual(["agent", "workspace"]);
  });
});
