// Unread is per user (accounts): each user's newest-seen post per channel, in the current workspace.
import { desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, mine } from "../db/scope";
import { me, ws } from "../lib/tenant";

const t = schema.channelReads;

/** The current user's read marker for each of these channels (missing = never read). */
export const readMarkers = async (channelIds: string[]): Promise<Map<string, string | null>> => {
  if (channelIds.length === 0) return new Map();
  const rows = await db().select().from(t).where(mine(t, inArray(t.channelId, channelIds)));
  return new Map(rows.map((r) => [r.channelId, r.lastReadPostId]));
};

/** Marks a channel read up to its newest post, for the current user only. Returns the marker. */
export const markRead = async (channelId: string): Promise<string | null> => {
  const [last] = await db()
    .select({ id: schema.posts.id })
    .from(schema.posts)
    .where(inWs(schema.posts, eq(schema.posts.channelId, channelId)))
    .orderBy(desc(schema.posts.id))
    .limit(1);
  const lastReadPostId = last?.id ?? null;
  await db()
    .insert(t)
    .values({ orgId: ws(), userId: me(), channelId, lastReadPostId })
    .onConflictDoUpdate({ target: [t.orgId, t.userId, t.channelId], set: { lastReadPostId, updatedAt: new Date() } });
  return lastReadPostId;
};
