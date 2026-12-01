// People in a workspace (accounts phase 2): who can be shared with, invited to a channel or @mentioned.
// Memberships are a cache of Clerk's (services/accounts.ts); someone who left has `leftAt` set.
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Person } from "@innbot/shared";
import { db, schema } from "../db/client";
import { me, ws } from "../lib/tenant";

const handleBase = (name: string | null, email: string | null, id: string) =>
  (name ?? email?.split("@")[0] ?? id.slice(-6))
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 24) || "member";

/** A display name that never shows an id. */
export const displayName = (u: { name: string | null; email: string | null } | undefined) => u?.name ?? u?.email?.split("@")[0] ?? "A member";

/**
 * Active members of the current workspace, oldest first, with handles unique in the workspace. A
 * handle never matches an agent's, so @scout always means the agent and a person named Scout is @scout2.
 */
export const listPeople = async (opts: { includeLeft?: boolean } = {}): Promise<Person[]> => {
  const m = schema.memberships;
  const agentSlugs = await db()
    .select({ slug: schema.agents.slug })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, ws()), eq(schema.agents.deleted, false)));
  const rows = await db()
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, imageUrl: schema.users.imageUrl, role: m.role, createdAt: m.createdAt })
    .from(m)
    .innerJoin(schema.users, eq(schema.users.id, m.userId))
    .where(and(eq(m.workspaceId, ws()), opts.includeLeft ? undefined : isNull(m.leftAt)))
    .orderBy(m.createdAt);
  const taken = new Set<string>(["chief", ...agentSlugs.map((a) => a.slug)]);
  return rows.map((r) => {
    const base = handleBase(r.name, r.email, r.id);
    let handle = base;
    for (let i = 2; taken.has(handle); i++) handle = `${base}${i}`;
    taken.add(handle);
    return { id: r.id, name: displayName(r), handle, email: r.email, imageUrl: r.imageUrl, role: r.role, isYou: r.id === me() };
  });
};

/** Is this user an active member of the current workspace? */
export const isMember = async (userId: string) => {
  const m = schema.memberships;
  const [row] = await db().select().from(m).where(and(eq(m.workspaceId, ws()), eq(m.userId, userId), isNull(m.leftAt)));
  return !!row;
};

/** Display names by user id (anyone ever in the workspace). */
export const namesOf = async (ids: string[]): Promise<Map<string, string>> => {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const rows = await db().select().from(schema.users).where(inArray(schema.users.id, uniq));
  return new Map(uniq.map((id) => [id, displayName(rows.find((r) => r.id === id))]));
};

/** Finds @handle mentions of people. */
export const parsePeopleMentions = (text: string, people: Pick<Person, "id" | "handle">[]): string[] => {
  const byHandle = new Map(people.map((p) => [p.handle, p.id]));
  const ids: string[] = [];
  for (const m of text.matchAll(/(^|[^\w@])@([a-z0-9][a-z0-9_-]{0,40})/gi)) {
    const id = byHandle.get(m[2]!.toLowerCase());
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
};
