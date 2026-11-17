// The tenant-aware query layer (docs/research/accounts-and-orgs.md §2). Every query on a domain table
// carries its workspace predicate through these helpers, which read the actor from lib/tenant.ts:
//
//   db().select().from(t.agents).where(mine(t.agents, eq(t.agents.id, id)))   // my agent in this workspace
//   db().select().from(t.posts).where(inWs(t.posts, eq(t.posts.channelId, c))) // this workspace's posts
//   db().insert(t.posts).values({ ...tenant(), ...row })                      // stamps orgId
//
// `mine()` is for tables with an owner column (agents, channels, routines, docs, secrets, providers,
// settings, memories, files, spend): in phase 1 only the owner sees them. Phase 2 widens it with
// agentAccess and channel members, in these helpers rather than at every call site.
//
// Tests install a query guard (installQueryGuard) that records any SQL touching a tenant table
// without an "org_id" in it, unless it ran inside asSystem().
import { and, eq, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { isSystem, me, ws } from "../lib/tenant";

type Cond = SQL | undefined;

/** Rows of the current workspace. */
export const inWs = (t: { orgId: AnyPgColumn }, ...conds: Cond[]): SQL => and(eq(t.orgId, ws()), ...conds)!;

/** The owner column of a table, whatever it's called. */
type Owned = { orgId: AnyPgColumn } & ({ ownerUserId: AnyPgColumn } | { userId: AnyPgColumn });
const ownerCol = (t: Owned): AnyPgColumn => ("ownerUserId" in t ? t.ownerUserId : t.userId);

/** Rows of the current workspace that the current user owns. */
export const mine = (t: Owned, ...conds: Cond[]): SQL => and(eq(t.orgId, ws()), eq(ownerCol(t), me()), ...conds)!;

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
