// Users, workspaces and memberships (docs/research/accounts-and-orgs.md §1, §2, §10).
//
// Authorisation reads the session token on every request; this maps its claims to our ids just in
// time and caches the answer, so a request costs no DB writes once someone has been seen. Clerk
// webhooks (api/webhooks.ts) only sync display data and memberships that end.
//
// Claim: the first Clerk user to sign in takes over the implicit local user (usr_local) and its
// personal workspace (ws_local), which hold everything from before accounts. Nothing is rewritten:
// usr_local just gains a clerkUserId. It happens once, and a ledger entry records it.
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db/client";
import { appendLedger } from "../lib/ledger";
import { newId } from "../lib/ids";
import { roleFrom, type Claims } from "../lib/auth";
import { asSystem, LOCAL_USER_ID, LOCAL_WORKSPACE_ID, withActor, type Actor } from "../lib/tenant";

/** Display data for a user or org, fetched from Clerk once when first seen (optional). */
export interface ProfileSource {
  user?(clerkUserId: string): Promise<{ email: string | null; name: string | null; imageUrl: string | null } | null>;
  org?(clerkOrgId: string): Promise<{ name: string } | null>;
}

/** What to do the first time a member is in a workspace: seed their team (services/onboarding.ts). */
export type Onboard = (a: Actor) => Promise<void>;

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { actor: Actor; at: number }>();
const inflight = new Map<string, Promise<Actor>>();

export const clearAccountCache = () => {
  cache.clear();
  inflight.clear();
};

const u = schema.users;
const w = schema.workspaces;
const m = schema.memberships;

/** Our user for a Clerk user: existing, or the claim of usr_local, or a new one. */
const userFor = async (clerkUserId: string, profiles: ProfileSource): Promise<{ id: string; claimed: boolean }> => {
  const d = db();
  const [found] = await d.select().from(u).where(eq(u.clerkUserId, clerkUserId));
  if (found) return { id: found.id, claimed: false };
  // First Clerk sign-in on this database: adopt the pre-accounts data.
  const [claimed] = await d
    .update(u)
    .set({ clerkUserId, updatedAt: new Date() })
    .where(and(eq(u.id, LOCAL_USER_ID), isNull(u.clerkUserId)))
    .returning();
  if (claimed) return { id: claimed.id, claimed: true };
  const id = newId("usr");
  const profile = await profiles.user?.(clerkUserId).catch(() => null);
  await d
    .insert(u)
    .values({ id, clerkUserId, email: profile?.email ?? null, name: profile?.name ?? null, imageUrl: profile?.imageUrl ?? null })
    .onConflictDoNothing();
  const [row] = await d.select().from(u).where(eq(u.clerkUserId, clerkUserId));
  return { id: row!.id, claimed: false };
};

const workspaceFor = async (userId: string, clerkOrgId: string | null, orgSlug: string | null, profiles: ProfileSource): Promise<string> => {
  const d = db();
  if (clerkOrgId) {
    const [found] = await d.select().from(w).where(eq(w.clerkOrgId, clerkOrgId));
    if (found) return found.id;
    const org = await profiles.org?.(clerkOrgId).catch(() => null);
    await d.insert(w).values({ id: newId("ws"), clerkOrgId, name: org?.name ?? orgSlug ?? "Workspace" }).onConflictDoNothing();
    const [row] = await d.select().from(w).where(eq(w.clerkOrgId, clerkOrgId));
    return row!.id;
  }
  const [found] = await d.select().from(w).where(eq(w.personalUserId, userId));
  if (found) return found.id;
  await d.insert(w).values({ id: newId("ws"), personalUserId: userId, name: "Personal" }).onConflictDoNothing();
  const [row] = await d.select().from(w).where(eq(w.personalUserId, userId));
  return row!.id;
};

/**
 * Maps verified claims to our actor, creating the user, workspace and membership on first sight and
 * onboarding a member the first time they are in a workspace.
 */
export const resolveActorFrom =
  (opts: { profiles?: ProfileSource; onboard?: Onboard; now?: () => number } = {}) =>
  async (claims: Claims): Promise<Actor> => {
    const now = opts.now ?? Date.now;
    const key = `${claims.sub}|${claims.orgId ?? ""}|${claims.orgRole ?? ""}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_MS) return hit.actor;
    const running = inflight.get(key);
    if (running) return running;
    const p = asSystem(async () => {
      const profiles = opts.profiles ?? {};
      const user = await userFor(claims.sub, profiles);
      const orgId = await workspaceFor(user.id, claims.orgId, claims.orgSlug, profiles);
      const role: Actor["role"] = claims.orgId ? roleFrom(claims.orgRole) : "owner";
      const d = db();
      await d
        .insert(m)
        .values({ workspaceId: orgId, userId: user.id, role })
        .onConflictDoUpdate({ target: [m.workspaceId, m.userId], set: { role, leftAt: null } });
      const [mem] = await d.select().from(m).where(and(eq(m.workspaceId, orgId), eq(m.userId, user.id)));
      const a: Actor = { userId: user.id, orgId, role };
      if (user.claimed) {
        await withActor({ userId: user.id, orgId: LOCAL_WORKSPACE_ID, role: "owner" }, () =>
          appendLedger({
            kind: "workspace",
            summary: "Signed in and claimed the existing workspace data",
            actor: "user",
            ref: { type: "workspace", id: LOCAL_WORKSPACE_ID },
            data: { clerkUserId: claims.sub, previousActor: "user" },
          }),
        );
      }
      if (!mem?.seededAt && opts.onboard) {
        await withActor(a, () => opts.onboard!(a));
        await d.update(m).set({ seededAt: new Date() }).where(and(eq(m.workspaceId, orgId), eq(m.userId, user.id)));
      }
      cache.set(key, { actor: a, at: now() });
      return a;
    });
    inflight.set(key, p);
    try {
      return await p;
    } finally {
      inflight.delete(key);
    }
  };

/** The workspace's display data, for bootstrap. */
export const workspaceInfo = (orgId: string) =>
  asSystem(async () => {
    const [row] = await db().select().from(w).where(eq(w.id, orgId));
    return { name: row?.name ?? "Personal", personal: !!row?.personalUserId || !row };
  });

/** Every member who has been onboarded, for boot-time seed upgrades. */
export const seededMembers = () =>
  asSystem(async () => {
    const rows = await db().select().from(m).where(isNull(m.leftAt));
    return rows.filter((r) => r.seededAt).map((r): Actor => ({ orgId: r.workspaceId, userId: r.userId, role: r.role }));
  });

// ---------- Sync from Clerk webhooks ----------

export const syncUser = (clerkUserId: string, p: { email: string | null; name: string | null; imageUrl: string | null }) =>
  asSystem(() => db().update(u).set({ ...p, updatedAt: new Date() }).where(eq(u.clerkUserId, clerkUserId)));

export const syncOrg = (clerkOrgId: string, name: string) => asSystem(() => db().update(w).set({ name }).where(eq(w.clerkOrgId, clerkOrgId)));

/**
 * A member left a workspace (§13): their agents are archived and their routines paused. Files stay
 * private to them, so nobody else can reach them. Returns what changed.
 */
export const memberLeft = (clerkOrgId: string, clerkUserId: string) =>
  asSystem(async () => {
    const d = db();
    const [ws] = await d.select().from(w).where(eq(w.clerkOrgId, clerkOrgId));
    const [user] = await d.select().from(u).where(eq(u.clerkUserId, clerkUserId));
    if (!ws || !user) return { agents: 0, routines: 0 };
    await d.update(m).set({ leftAt: new Date() }).where(and(eq(m.workspaceId, ws.id), eq(m.userId, user.id)));
    clearAccountCache();
    const agents = await d
      .update(schema.agents)
      .set({ archived: true, updatedAt: new Date() })
      .where(and(eq(schema.agents.orgId, ws.id), eq(schema.agents.ownerUserId, user.id), eq(schema.agents.archived, false)))
      .returning();
    const routines = await d
      .update(schema.routines)
      .set({ paused: true, pausedReason: "owner_left" })
      .where(and(eq(schema.routines.orgId, ws.id), eq(schema.routines.ownerUserId, user.id), eq(schema.routines.deleted, false)))
      .returning();
    await withActor({ orgId: ws.id, userId: user.id, role: "member" }, () =>
      appendLedger({
        kind: "workspace",
        summary: `A member left: ${agents.length} agents archived, ${routines.length} routines paused`,
        actor: "innbot",
        ref: { type: "user", id: user.id },
      }),
    );
    return { agents: agents.length, routines: routines.length };
  });
