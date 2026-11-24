// A Chief of Staff for each person. Their Home is their DM with it, it keeps their own memory and it
// works with their own sign-ins. They can add it to channels like any agent of theirs, so a shared
// channel can hold several people's Chiefs; each person's messages reach only their own.
//
// Earlier, a workspace had one team Chief that everyone shared, each with their own Home. This splits
// it, once, keeping everyone's history: the team Chief becomes the keeper's (the earliest admin), and
// every other person gets their own, with their Home, its conversations, posts, notes and routines.
// What the team Chief learned in team channels is copied to each person's Chief.
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, TEAM_OWNER, tenant } from "../db/scope";
import { me, ws } from "../lib/tenant";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { avatarFor, configAt, createAgent } from "../services/agents";
import { teamKeeper } from "../services/accounts";

export const CHIEF = {
  name: "Chief of Staff",
  slug: "chief",
  description: "Your chief of staff. Plans the work, hands it to the team and keeps track of what's open.",
  persona:
    "You are the Chief of Staff, the user's right hand in innbot and the lead of their agent team. You turn what the user wants into a plan, hand each part to the right specialist and bring the results back as one clear answer: Scout for social listening, Researcher for competitors and websites, Strategist for positioning, Analyst for audience insight. Do quick or general tasks yourself. Keep track of what is in flight, what is waiting on the user and what is due, and mention it briefly when it matters. When a request is unclear or a plan won't work, say so, and recommend a next step rather than listing options.",
};

type AgentRow = typeof schema.agents.$inferSelect;
const A = schema.agents;
const C = schema.channels;
const M = schema.channelMembers;

/** Frees the "chief" handle for a person: an archived agent of theirs holding it is renamed. */
const freeChiefSlug = async (userId: string) => {
  const held = await db().select().from(A).where(inWs(A, eq(A.ownerUserId, userId), eq(A.slug, CHIEF.slug)));
  for (const r of held) {
    if (r.isDefault && !r.archived && !r.deleted) continue;
    await db().update(A).set({ slug: `${CHIEF.slug}-earlier-${r.id.slice(-6)}` }).where(inWs(A, eq(A.id, r.id)));
  }
};

/** Team channels a Chief sits in: every person's Chief belongs there too. */
const teamChannelsWithAChief = async () => {
  const d = db();
  const rows = await d
    .select({ channelId: M.channelId })
    .from(M)
    .innerJoin(A, and(eq(A.orgId, M.orgId), eq(A.id, M.agentId)))
    .innerJoin(C, and(eq(C.orgId, M.orgId), eq(C.id, M.channelId)))
    .where(and(eq(M.orgId, ws()), eq(A.isDefault, true), eq(C.ownerUserId, TEAM_OWNER), eq(C.kind, "topic")));
  return [...new Set(rows.map((r) => r.channelId))];
};

const joinQuietly = async (agentId: string, channelIds: string[]) => {
  for (const channelId of channelIds) await db().insert(M).values({ ...tenant(), channelId, agentId }).onConflictDoNothing();
};

/** The current person's Chief of Staff, made if they have none (their Home comes with it). */
export const ensureMyChief = async (): Promise<AgentRow> => {
  const own = async () => (await db().select().from(A).where(inWs(A, eq(A.ownerUserId, me()), eq(A.isDefault, true), eq(A.archived, false), eq(A.deleted, false))))[0];
  const existing = await own();
  if (existing) return existing;
  await freeChiefSlug(me());
  const channels = await teamChannelsWithAChief();
  await createAgent({ name: CHIEF.name, slug: CHIEF.slug, isDefault: true, description: CHIEF.description, config: { persona: CHIEF.persona }, actor: "seed" });
  const made = (await own())!;
  await joinQuietly(made.id, channels);
  return made;
};

/**
 * Splits a shared team Chief into one per person. Idempotent: with no team Chief left it does nothing.
 * Runs with admin rights (seed).
 */
export const personalChiefs = async (): Promise<{ split: number }> => {
  const d = db();
  const teamChiefs = await d.select().from(A).where(inWs(A, eq(A.ownerUserId, TEAM_OWNER), eq(A.isDefault, true), eq(A.deleted, false))).orderBy(A.createdAt);
  let split = 0;
  for (const chief of teamChiefs) {
    const keeper = (await teamKeeper(ws())).userId;
    const cfg = await configAt(chief.id, chief.configVersion);
    const teamChannels = await teamChannelsWithAChief();
    const learned = await d.select().from(schema.memories).where(inWs(schema.memories, eq(schema.memories.agentId, chief.id), eq(schema.memories.userId, TEAM_OWNER)));
    const homes = await d.select().from(C).where(inWs(C, eq(C.agentId, chief.id), eq(C.kind, "home"))).orderBy(C.createdAt);

    for (const home of homes.filter((h) => h.ownerUserId !== keeper)) {
      const person = home.ownerUserId;
      const [has] = await d.select().from(A).where(inWs(A, eq(A.ownerUserId, person), eq(A.isDefault, true), eq(A.archived, false), eq(A.deleted, false)));
      let id = has?.id;
      if (!id) {
        await freeChiefSlug(person);
        id = newId("agt");
        await d.insert(A).values({
          ...tenant(),
          ownerUserId: person,
          id,
          slug: CHIEF.slug,
          name: chief.name,
          description: chief.description,
          avatar: chief.avatar ?? avatarFor(CHIEF.slug),
          isDefault: true,
          dmChannelId: home.id,
          configVersion: 1,
        });
        await d.insert(schema.agentConfigVersions).values({ ...tenant(), agentId: id, version: 1, config: cfg! });
      }
      // Their Home, and everything in it, is now with their own Chief.
      await d.update(C).set({ agentId: id, leadAgentId: id }).where(inWs(C, eq(C.id, home.id)));
      await d.delete(M).where(inWs(M, eq(M.channelId, home.id), eq(M.agentId, chief.id)));
      await d.insert(M).values({ ...tenant(), channelId: home.id, agentId: id }).onConflictDoNothing();
      await d.update(schema.conversations).set({ agentId: id }).where(inWs(schema.conversations, eq(schema.conversations.channelId, home.id), eq(schema.conversations.agentId, chief.id)));
      await d.update(schema.runs).set({ agentId: id }).where(inWs(schema.runs, eq(schema.runs.channelId, home.id), eq(schema.runs.agentId, chief.id)));
      await d.update(schema.posts).set({ authorAgentId: id }).where(inWs(schema.posts, eq(schema.posts.channelId, home.id), eq(schema.posts.authorAgentId, chief.id)));
      // Their notes and routines for it.
      await d.update(schema.memories).set({ agentId: id }).where(inWs(schema.memories, eq(schema.memories.agentId, chief.id), eq(schema.memories.userId, person)));
      await d.update(schema.routines).set({ agentId: id }).where(inWs(schema.routines, eq(schema.routines.agentId, chief.id), eq(schema.routines.ownerUserId, person)));
      // What the team Chief learned in team channels, as their Chief's own notes.
      for (const m of learned) {
        await d.insert(schema.memories).values({ ...m, id: newId("mem"), userId: person, agentId: id });
      }
      await joinQuietly(id, teamChannels);
      split++;
    }

    // The team Chief becomes the keeper's own, with their Home.
    await freeChiefSlug(keeper);
    const [keeperHome] = homes.filter((h) => h.ownerUserId === keeper);
    await d
      .update(A)
      .set({ ownerUserId: keeper, ...(keeperHome ? { dmChannelId: keeperHome.id } : {}), updatedAt: new Date() })
      .where(inWs(A, eq(A.id, chief.id)));
    await d.update(schema.memories).set({ userId: keeper }).where(inWs(schema.memories, eq(schema.memories.agentId, chief.id), eq(schema.memories.userId, TEAM_OWNER)));
    await d.delete(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.agentId, chief.id)));
  }
  if (split || teamChiefs.length) {
    await appendLedger({ kind: "workspace", summary: `Everyone has their own Chief of Staff now${split ? ` (${split + 1} in all)` : ""}`, actor: "innbot", data: { split } });
  }
  return { split };
};
