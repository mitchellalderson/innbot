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

/** The name migration 0009 gave the implicit local user. Never shown to others as a person's name. */
const LOCAL_PLACEHOLDER_NAME = "You";

/** Copies the Clerk profile onto our user (a claim keeps usr_local's row, named "You"). */
const fillProfile = async (id: string, clerkUserId: string, profiles: ProfileSource) => {
  const p = await profiles.user?.(clerkUserId).catch(() => null);
  if (!p) return;
  await db()
    .update(u)
    .set({ ...(p.name ? { name: p.name } : {}), ...(p.email ? { email: p.email } : {}), ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}), updatedAt: new Date() })
    .where(eq(u.id, id));
};

/** Our user for a Clerk user: existing, or the claim of usr_local, or a new one. */
const userFor = async (clerkUserId: string, profiles: ProfileSource): Promise<{ id: string; claimed: boolean }> => {
  const d = db();
  const [found] = await d.select().from(u).where(eq(u.clerkUserId, clerkUserId));
  if (found) {
    // No name yet, or still the local placeholder ("You") from before a claim copied the profile.
    if (!found.name || (found.id === LOCAL_USER_ID && found.name === LOCAL_PLACEHOLDER_NAME)) await fillProfile(found.id, clerkUserId, profiles);
    return { id: found.id, claimed: false };
  }
  // First Clerk sign-in on this database: adopt the pre-accounts data, with this person's profile.
  const [claimed] = await d
    .update(u)
    .set({ clerkUserId, updatedAt: new Date() })
    .where(and(eq(u.id, LOCAL_USER_ID), isNull(u.clerkUserId)))
    .returning();
  if (claimed) {
    await fillProfile(claimed.id, clerkUserId, profiles);
    return { id: claimed.id, claimed: true };
  }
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

/**
 * Who acts for the team when nobody started the work (its agents' heartbeat, its docs' weekly review):
 * the workspace's earliest owner or admin, else its earliest member. A local install: its owner.
 */
export const teamKeeper = (orgId: string) =>
  asSystem(async (): Promise<Actor> => {
    const rows = await db().select().from(m).where(and(eq(m.workspaceId, orgId), isNull(m.leftAt))).orderBy(m.createdAt);
    const k = rows.find((r) => r.role === "owner" || r.role === "admin") ?? rows[0];
    return k ? { orgId, userId: k.userId, role: k.role } : { orgId, userId: LOCAL_USER_ID, role: "owner" };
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

/** What leaving changed. */
export interface LeaveResult {
  agents: number;
  routines: number;
  files: number;
  secrets: number;
  channels: number;
}

/** A member left a workspace, by Clerk ids (the organizationMembership.deleted webhook). */
export const memberLeft = (clerkOrgId: string, clerkUserId: string) =>
  asSystem(async (): Promise<LeaveResult> => {
    const d = db();
    const [ws] = await d.select().from(w).where(eq(w.clerkOrgId, clerkOrgId));
    const [user] = await d.select().from(u).where(eq(u.clerkUserId, clerkUserId));
    if (!ws || !user) return { agents: 0, routines: 0, files: 0, secrets: 0, channels: 0 };
    return memberLeftIds(ws.id, user.id);
  });

/**
 * A member left a workspace (§13, accounts phase 2). Nothing is handed to anyone:
 * - their agents are archived (so they drop out of everyone's sidebar), and what they shared is unshared;
 * - their routines pause;
 * - their files are archived: still readable where they were already posted, nowhere new;
 * - their secrets and model keys are deleted (the doc's default; no grace period yet);
 * - they leave every channel, and lose what others shared with them.
 * Runs already going finish; nothing new starts for them (routines are paused, sign-in no longer has this org).
 */
export const memberLeftIds = (orgId: string, userId: string) =>
  asSystem(async (): Promise<LeaveResult> => {
    const d = db();
    const S = schema;
    await d.update(m).set({ leftAt: new Date() }).where(and(eq(m.workspaceId, orgId), eq(m.userId, userId)));
    clearAccountCache();
    const agents = await d
      .update(S.agents)
      .set({ archived: true, updatedAt: new Date() })
      .where(and(eq(S.agents.orgId, orgId), eq(S.agents.ownerUserId, userId), eq(S.agents.archived, false)))
      .returning({ id: S.agents.id });
    await d.delete(S.agentAccess).where(and(eq(S.agentAccess.orgId, orgId), eq(S.agentAccess.grantedByUserId, userId)));
    await d.delete(S.agentAccess).where(and(eq(S.agentAccess.orgId, orgId), eq(S.agentAccess.principalType, "user"), eq(S.agentAccess.principalId, userId)));
    const routines = await d
      .update(S.routines)
      .set({ paused: true, pausedReason: "owner_left" })
      .where(and(eq(S.routines.orgId, orgId), eq(S.routines.ownerUserId, userId), eq(S.routines.deleted, false)))
      .returning({ id: S.routines.id });
    const files = await d
      .update(S.files)
      .set({ archivedAt: new Date() })
      .where(and(eq(S.files.orgId, orgId), eq(S.files.ownerUserId, userId), isNull(S.files.archivedAt)))
      .returning({ id: S.files.id });
    const secrets = await d.delete(S.secrets).where(and(eq(S.secrets.orgId, orgId), eq(S.secrets.ownerUserId, userId))).returning({ name: S.secrets.name });
    await d.delete(S.providers).where(and(eq(S.providers.orgId, orgId), eq(S.providers.userId, userId)));
    const channels = await d
      .delete(S.channelPeople)
      .where(and(eq(S.channelPeople.orgId, orgId), eq(S.channelPeople.userId, userId)))
      .returning({ id: S.channelPeople.channelId });
    const out = { agents: agents.length, routines: routines.length, files: files.length, secrets: secrets.length, channels: channels.length };
    await withActor({ orgId, userId, role: "member" }, () =>
      appendLedger({
        kind: "workspace",
        summary: `A member left: ${out.agents} agents and ${out.files} files archived, ${out.routines} routines paused, ${out.secrets} secrets deleted, removed from ${out.channels} channels`,
        actor: "innbot",
        ref: { type: "user", id: userId },
        data: out,
      }),
    );
    return out;
  });
