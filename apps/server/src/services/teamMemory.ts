// Team memory: what agents learn about the work in a team channel belongs to the team, so every
// member's runs recall it. What someone tells an agent in their own DM or Home stays theirs, and notes
// about a person (the user profile) are always theirs.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, TEAM_OWNER } from "../db/scope";
import { me } from "../lib/tenant";

/**
 * Whose pool a work fact goes to: the team's when a team agent learns it in a team channel, else the
 * person's. A personal agent (someone's Chief of Staff) keeps what it learns for its owner.
 */
export const workMemoryOwner = async (channelId: string, agentId: string): Promise<string> => {
  const [ch] = await db().select({ ownerUserId: schema.channels.ownerUserId }).from(schema.channels).where(inWs(schema.channels, eq(schema.channels.id, channelId)));
  if (ch?.ownerUserId !== TEAM_OWNER) return me();
  const [agent] = await db().select({ ownerUserId: schema.agents.ownerUserId }).from(schema.agents).where(inWs(schema.agents, eq(schema.agents.id, agentId)));
  return agent?.ownerUserId === TEAM_OWNER ? TEAM_OWNER : me();
};
