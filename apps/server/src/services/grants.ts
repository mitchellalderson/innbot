// Standing "always" grants, listed in settings so the user can see and revoke them.
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Grant } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs } from "../db/scope";
import { appendLedger } from "../lib/ledger";
import { me } from "../lib/tenant";

/** A learned grant's target in words: "slack.post_message", "linear · create_issue", "#marketing". */
export const describeTarget = (target: string | null): string => {
  if (!target) return "One exact request";
  const conn = /^connector:([^/]+)\/(.+)$/.exec(target);
  if (conn) return `${conn[1]}.${conn[2]}`;
  const mcp = /^mcp:([^/]+)\/(.+)$/.exec(target);
  if (mcp) return `${mcp[1]} · ${mcp[2]}`;
  const at = /^(.+)@(host|channel):(.+)$/.exec(target);
  if (at) return `${at[1]} · ${at[2] === "channel" && !at[3]!.startsWith("chn_") ? `#${at[3]}` : at[3]}`;
  return target;
};

/** The current user's live "always" grants, newest first. */
export const listGrants = async (): Promise<Grant[]> => {
  const g = schema.grants;
  const rows = await db()
    .select()
    .from(g)
    .where(inWs(g, and(eq(g.grantedByUserId, me()), eq(g.scope, "always"), eq(g.revoked, false))))
    .orderBy(desc(g.createdAt));
  const ids = [...new Set(rows.map((r) => r.agentId))];
  const agents = ids.length ? await db().select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(inWs(schema.agents, inArray(schema.agents.id, ids))) : [];
  const names = new Map(agents.map((a) => [a.id, a.name]));
  return rows.map((r) => ({
    id: r.id,
    agentId: r.agentId,
    agentName: names.get(r.agentId) ?? "Agent",
    tool: r.tool,
    covers: describeTarget(r.target),
    account: r.account,
    host: r.host,
    learned: !!r.target,
    createdAt: r.createdAt.toISOString(),
  }));
};

/** Revokes one of the current user's grants. Returns false if it isn't theirs or is already gone. */
export const revokeGrant = async (id: string): Promise<boolean> => {
  const g = schema.grants;
  const [row] = await db()
    .update(g)
    .set({ revoked: true })
    .where(inWs(g, and(eq(g.id, id), eq(g.grantedByUserId, me()), eq(g.revoked, false))))
    .returning();
  if (!row) return false;
  await appendLedger({ kind: "grant", summary: `Revoked: always allow ${row.tool} (${describeTarget(row.target)})`, actor: "user", ref: { type: "grant", id }, data: { tool: row.tool } });
  return true;
};
