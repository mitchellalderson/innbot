// The tenant-aware query layer (docs/research/accounts-and-orgs.md §2). Every query on a domain table
// carries its workspace predicate through these helpers, which read the actor from lib/tenant.ts:
//
//   db().select().from(t.agents).where(mine(t.agents, eq(t.agents.id, id)))   // my agent in this workspace
//   db().select().from(t.posts).where(inWs(t.posts, eq(t.posts.channelId, c))) // this workspace's posts
//   db().insert(t.posts).values({ ...tenant(), ...row })                      // stamps orgId
//
// `mine()` is for tables with an owner column (agents, channels, routines, docs, secrets, providers,
// settings, memories, files, spend): only the owner. It is what every write and every config read uses.
//
// Phase 2 (sharing) widens reads in two helpers, not at every call site:
// - `usable(t.agents)`: agents I own, plus agents shared with me or with the whole workspace for use
//   (agent_access). Someone with use access can talk to it, never see or change its config (§13).
// - `visible(t.channels)`: channels I own, plus topic channels I'm a person in (channel_people).
//
// Tests install a query guard (installQueryGuard) that records any SQL touching a tenant table
// without an "org_id" in it, unless it ran inside asSystem().
import { and, eq, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { actor, isSystem, me, ws } from "../lib/tenant";
import type { agents as agentsT, channels as channelsT } from "./schema";

type Cond = SQL | undefined;

/** Rows of the current workspace. */
export const inWs = (t: { orgId: AnyPgColumn }, ...conds: Cond[]): SQL => and(eq(t.orgId, ws()), ...conds)!;

/** The owner column of a table, whatever it's called. */
type Owned = { orgId: AnyPgColumn } & ({ ownerUserId: AnyPgColumn } | { userId: AnyPgColumn });
const ownerCol = (t: Owned): AnyPgColumn => ("ownerUserId" in t ? t.ownerUserId : t.userId);

/**
 * The owner of the workspace's team: the starter agents, #marketing and the living docs belong to the
 * workspace, not to a person. Everyone uses them; admins change them. Team memory (what agents learn in
 * team channels) is stored under this owner too.
 */
export const TEAM_OWNER = "team";

/** Workspace owners and admins change the team. On a single-user install that is the local owner. */
export const isAdmin = () => {
  const r = actor().role;
  return r === "owner" || r === "admin";
};

/** Rows the current user may change: their own, plus the team's when they are an admin. */
export const editable = (t: Owned, ...conds: Cond[]): SQL =>
  isAdmin() ? and(eq(t.orgId, ws()), or(eq(ownerCol(t), me()), eq(ownerCol(t), TEAM_OWNER)), ...conds)! : mine(t, ...conds);

/** Rows the current user owns or the team owns (docs, memory): read and written by everyone. */
export const ours = (t: Owned, ...conds: Cond[]): SQL => and(eq(t.orgId, ws()), or(eq(ownerCol(t), me()), eq(ownerCol(t), TEAM_OWNER)), ...conds)!;

/**
 * Routines the current user may see: their own, plus every routine on a team agent (read-only unless
 * theirs: a routine runs on its owner's keys, so only its owner changes it).
 */
export const seenRoutines = (t: { orgId: AnyPgColumn; ownerUserId: AnyPgColumn; agentId: AnyPgColumn }, ...conds: Cond[]): SQL =>
  and(
    eq(t.orgId, ws()),
    or(
      eq(t.ownerUserId, me()),
      sql`exists (select 1 from "agents" ta where ta."org_id" = ${t.orgId} and ta."id" = ${t.agentId} and ta."owner_user_id" = ${TEAM_OWNER})`,
    ),
    ...conds,
  )!;

/** Rows of the current workspace that the current user owns. */
export const mine = (t: Owned, ...conds: Cond[]): SQL => and(eq(t.orgId, ws()), eq(ownerCol(t), me()), ...conds)!;

/**
 * Agents the current user may use: their own, or shared with them (or with everyone in the workspace)
 * and not archived. Reads only: config, archive and delete stay on `mine()`.
 */
export const usable = (t: typeof agentsT, ...conds: Cond[]): SQL =>
  and(
    eq(t.orgId, ws()),
    or(
      eq(t.ownerUserId, me()),
      and(eq(t.ownerUserId, TEAM_OWNER), eq(t.deleted, false)),
      and(
        eq(t.archived, false),
        eq(t.deleted, false),
        sql`exists (select 1 from "agent_access" aa where aa."org_id" = ${t.orgId} and aa."agent_id" = ${t.id} and ((aa."principal_type" = 'user' and aa."principal_id" = ${me()}) or aa."principal_type" = 'org'))`,
      ),
    ),
    ...conds,
  )!;

/** Channels the current user can see: their own (Home, DMs, topics they made), the team's, and topics they are a person in. */
export const visible = (t: typeof channelsT, ...conds: Cond[]): SQL =>
  and(
    eq(t.orgId, ws()),
    or(
      eq(t.ownerUserId, me()),
      eq(t.ownerUserId, TEAM_OWNER),
      sql`exists (select 1 from "channel_people" cp where cp."org_id" = ${t.orgId} and cp."channel_id" = ${t.id} and cp."user_id" = ${me()})`,
    ),
    ...conds,
  )!;

/** Values to spread into an insert: the current workspace. */
export const tenant = () => ({ orgId: ws() });
/** Values to spread into an insert on an owned table (owner column named ownerUserId). */
export const owned = () => ({ orgId: ws(), ownerUserId: me() });

// ---------- Test-time guard ----------

/** Tables that are not tenant data (accounts themselves). */
const GLOBAL_TABLES = new Set(["users", "workspaces", "memberships", "settings", "__drizzle_migrations"]);

let violations: string[] | null = null;
let tenantTables: Set<string> | null = null;

/** Starts recording tenant queries with no org_id predicate. Returns the list it fills. */
export const installQueryGuard = (tables: string[]) => {
  tenantTables = new Set(tables.filter((n) => !GLOBAL_TABLES.has(n)));
  violations = [];
  return violations;
};

/** Called by the db logger for every query (db/client.ts). */
export const guardQuery = (query: string) => {
  if (!violations || !tenantTables || isSystem()) return;
  const touched = [...query.matchAll(/(?:from|into|update|join)\s+"([a-z_]+)"/gi)].map((m) => m[1]!);
  if (!touched.some((n) => tenantTables!.has(n))) return;
  if (!/"org_id"/.test(query)) violations.push(query);
};
