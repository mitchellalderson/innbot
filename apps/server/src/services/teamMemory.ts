// Team memory: what agents learn about the work in a team channel belongs to the team, so every
// member's runs recall it. What someone tells an agent in their own DM or Home stays theirs, and notes
// about a person (the user profile) are always theirs.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, TEAM_OWNER } from "../db/scope";
import { me } from "../lib/tenant";

/** Whose pool a work fact learned in this channel goes to: the team's in a team channel, else the person's. */
export const workMemoryOwner = async (channelId: string): Promise<string> => {
  const [ch] = await db().select({ ownerUserId: schema.channels.ownerUserId }).from(schema.channels).where(inWs(schema.channels, eq(schema.channels.id, channelId)));
  return ch?.ownerUserId === TEAM_OWNER ? TEAM_OWNER : me();
};
