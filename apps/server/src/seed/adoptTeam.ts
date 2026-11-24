// One team per workspace. Before this, every member was seeded their own copy of the starter team,
// #marketing and the living docs. This folds them into one, once, and keeps everyone's history:
//
// - The earliest copy of each starter agent becomes the team's. (Each person keeps their own Chief.)
// - Later copies are archived. Their owners' DMs and Home are re-pointed at the team agent, so each
//   person keeps their conversation; their private notes follow; seeded routines on a copy are retired
//   (the team's own routines remain), other routines move to the team agent.
// - The earliest #marketing becomes the team channel; later ones are archived as "#marketing-earlier".
// - The earliest living doc of each kind becomes the team's; later ones stay as "(earlier copy)".
//
// Idempotent: with nothing left to fold it does nothing.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, TEAM_OWNER, tenant } from "../db/scope";
import { appendLedger } from "../lib/ledger";

type AgentRow = typeof schema.agents.$inferSelect;

export const adoptTeam = async (opts: { slugs: string[]; channelSlug: string; docSlugs: string[]; seededRoutineNames: string[] }) => {
  const d = db();
  const A = schema.agents;
  const all = await d.select().from(A).where(inWs(A, eq(A.deleted, false))).orderBy(A.createdAt);
  let folded = 0;
  let adopted = 0;

  // The Chief of Staff isn't folded: everyone keeps their own (chiefs.ts).
  for (const key of opts.slugs) {
    const match = (a: AgentRow) => a.slug === key && !!a.starter && !a.isDefault;
    let team = all.find((a) => a.ownerUserId === TEAM_OWNER && match(a));
    const copies = all.filter((a) => a.ownerUserId !== TEAM_OWNER && match(a));
    if (!copies.length) continue;
    if (!team) {
      team = copies.find((a) => !a.archived) ?? copies[0]!;
      await d.update(A).set({ ownerUserId: TEAM_OWNER, archived: false, updatedAt: new Date() }).where(inWs(A, eq(A.id, team.id)));
      await d.delete(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.agentId, team.id)));
      adopted++;
    }
    // Archived copies are already folded (or were retired by their owner): leave them.
    for (const dup of copies.filter((a) => a.id !== team!.id && !a.archived)) {
      await fold(dup, team, opts.seededRoutineNames);
      folded++;
    }
  }

  // #marketing: one team channel.
  const C = schema.channels;
  const chans = await d.select().from(C).where(inWs(C, eq(C.kind, "topic"), eq(C.slug, opts.channelSlug))).orderBy(C.createdAt);
  if (chans.length && !chans.some((c) => c.ownerUserId === TEAM_OWNER)) {
    const keep = chans.find((c) => !c.archived) ?? chans[0]!;
    await d.update(C).set({ ownerUserId: TEAM_OWNER, archived: false }).where(inWs(C, eq(C.id, keep.id)));
  }
  for (const c of chans.filter((c) => c.ownerUserId !== TEAM_OWNER)) {
    if (!(await d.select({ id: C.id }).from(C).where(inWs(C, eq(C.id, c.id), eq(C.ownerUserId, TEAM_OWNER)))).length) {
      await d.update(C).set({ archived: true, slug: `${opts.channelSlug}-earlier`, title: `${c.title} (earlier)` }).where(inWs(C, eq(C.id, c.id)));
    }
  }

  // Living docs: one team doc per kind.
  const D = schema.docs;
  for (const slug of opts.docSlugs) {
    const docs = await d.select().from(D).where(inWs(D, eq(D.slug, slug), isNull(D.deletedAt))).orderBy(D.createdAt);
    if (!docs.length) continue;
    if (!docs.some((x) => x.ownerUserId === TEAM_OWNER)) await d.update(D).set({ ownerUserId: TEAM_OWNER }).where(inWs(D, eq(D.id, docs[0]!.id)));
    const teamId = docs.some((x) => x.ownerUserId === TEAM_OWNER) ? docs.find((x) => x.ownerUserId === TEAM_OWNER)!.id : docs[0]!.id;
    for (const x of docs.filter((x) => x.id !== teamId)) {
      await d.update(D).set({ slug: `${slug}-earlier`, title: `${x.title} (earlier copy)`, ownerAgentId: null }).where(inWs(D, eq(D.id, x.id)));
    }
  }

  if (adopted || folded) {
    await appendLedger({
      kind: "workspace",
      summary: `The starter team now belongs to the workspace${folded ? `: ${folded} personal ${folded === 1 ? "copy" : "copies"} folded in` : ""}`,
      actor: "innbot",
      data: { adopted, folded },
    });
  }
  return { adopted, folded };
};

/** Folds one person's copy of a starter agent into the team's, keeping their conversations and notes. */
const fold = async (dup: AgentRow, team: AgentRow, seededRoutineNames: string[]) => {
  const d = db();
  const C = schema.channels;
  const M = schema.channelMembers;
  // Their DM (or Home) with the copy becomes their DM with the team agent, unless they already have one.
  const theirs = await d.select().from(C).where(inWs(C, eq(C.agentId, dup.id), inArray(C.kind, ["dm", "home"])));
  for (const ch of theirs) {
    const [has] = await d.select({ id: C.id }).from(C).where(inWs(C, eq(C.agentId, team.id), eq(C.kind, ch.kind), eq(C.ownerUserId, ch.ownerUserId)));
    if (has) continue;
    await d.update(C).set({ agentId: team.id, leadAgentId: team.id }).where(inWs(C, eq(C.id, ch.id)));
  }
  // Wherever the copy was a member, the team agent is now.
  const where = await d.select().from(M).where(inWs(M, eq(M.agentId, dup.id)));
  for (const m of where) await d.insert(M).values({ ...tenant(), channelId: m.channelId, agentId: team.id }).onConflictDoNothing();
  await d.delete(M).where(inWs(M, eq(M.agentId, dup.id)));
  await d.update(C).set({ leadAgentId: team.id }).where(inWs(C, eq(C.leadAgentId, dup.id)));
  // Their notes for it carry over (still theirs).
  await d.update(schema.memories).set({ agentId: team.id }).where(inWs(schema.memories, eq(schema.memories.agentId, dup.id)));
  // Seeded routines are the team's already; their own routines move to the team agent.
  const R = schema.routines;
  for (const r of await d.select().from(R).where(inWs(R, eq(R.agentId, dup.id), eq(R.deleted, false)))) {
    if (seededRoutineNames.includes(r.name)) await d.update(R).set({ deleted: true, paused: true, pausedReason: "merged" }).where(inWs(R, eq(R.id, r.id)));
    else await d.update(R).set({ agentId: team.id }).where(inWs(R, eq(R.id, r.id)));
  }
  await d.delete(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.agentId, dup.id)));
  await d.update(schema.agents).set({ archived: true, isDefault: false, updatedAt: new Date() }).where(inWs(schema.agents, eq(schema.agents.id, dup.id)));
};
