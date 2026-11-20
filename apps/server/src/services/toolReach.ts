// What an agent can reach: its connector and MCP server lists, or every active one when its scope
// says "all" (the default for new agents, so a connector added later works for everyone at once).
// Reach is only what the agent may try: effects, approvals and taint still apply to every call.
import type { ToolScope } from "@innbot/shared";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs } from "../db/scope";

/** Ids of the connectors this scope reaches. */
export const connectorIds = async (s: ToolScope): Promise<string[]> => {
  if (!s.allConnectors) return s.packages;
  const t = schema.connectorPackages;
  const rows = await db().select({ id: t.id, activeHash: t.activeHash, status: t.status }).from(t).where(inWs(t));
  return rows.filter((r) => r.activeHash && r.status !== "removed").map((r) => r.id);
};

/** Ids of the MCP servers this scope reaches. */
export const mcpServerIds = async (s: ToolScope): Promise<string[]> => {
  if (!s.allMcpServers) return s.mcpServers;
  const t = schema.mcpServers;
  return (await db().select({ id: t.id }).from(t).where(inWs(t, eq(t.enabled, true)))).map((r) => r.id);
};

/**
 * A new agent made by another agent reaches at most what its maker does (power only narrows): the
 * maker's "all" carries over as "all", a maker's list as that list.
 */
export const inheritReach = (maker: ToolScope): Pick<ToolScope, "packages" | "mcpServers" | "allConnectors" | "allMcpServers"> => ({
  packages: maker.allConnectors ? [] : maker.packages,
  mcpServers: maker.allMcpServers ? [] : maker.mcpServers,
  allConnectors: !!maker.allConnectors,
  allMcpServers: !!maker.allMcpServers,
});
