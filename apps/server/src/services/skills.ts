// Skills (§3.5): saved know-how in the SKILL.md format, per workspace. Agents read published skills
// with the SDK's `open_skill`; a draft does nothing until the user publishes it.
//
// The save-as-skill offer: after a long, clean run the user started (no taint, not a routine, not a
// sub-agent, several tool steps, success), the host offers once to save it as a skill. Accepting
// writes a draft; only the user can publish it.
import { asc, desc, eq, isNull, lte } from "drizzle-orm";
import type { SkillSource } from "inngest/experimental/agents";
import { z } from "zod";
import { parseSkillMd, renderSkillMd, type Skill, type SkillOffer } from "@innbot/shared";
import { db, schema } from "../db/client";
import { editable, inWs, mine, tenant } from "../db/scope";
import { HttpError } from "../api/http";
import { newId, truncate } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { me } from "../lib/tenant";
import { createPost, updatePost } from "./channels";
import { getRunRow } from "./runs";
import { SEED_SKILLS } from "../seed/skills";

const t = schema.skills;
type Row = typeof t.$inferSelect;

export const toSkill = (r: Row): Skill => ({
  id: r.id,
  name: r.name,
  description: r.description,
  body: r.body,
  files: r.files,
  status: r.status,
  source: r.source,
  fromRunId: r.fromRunId,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export const listSkills = async () => (await db().select().from(t).where(inWs(t, isNull(t.deletedAt))).orderBy(asc(t.name))).map(toSkill);

export const getSkillRow = async (ref: string) => {
  const rows = await db().select().from(t).where(inWs(t, isNull(t.deletedAt)));
  return rows.find((r) => r.id === ref) ?? rows.find((r) => r.name === ref) ?? null;
};

const parseOr400 = (markdown: string) => {
  const p = parseSkillMd(markdown);
  if ("error" in p) throw new HttpError(400, "invalid_skill", p.error);
  if (!p.body) throw new HttpError(400, "invalid_skill", "Add the instructions below the front matter.");
  return p;
};

/** A free name: `name`, or `name-2`, `name-3`… (tombstones count, so a deleted seed stays deleted). */
const freeName = async (name: string, exceptId?: string) => {
  const taken = new Set((await db().select({ id: t.id, name: t.name }).from(t).where(inWs(t))).filter((r) => r.id !== exceptId).map((r) => r.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name}-${i}`.slice(0, 64))) return `${name}-${i}`.slice(0, 64);
};

export const createSkill = async (input: { markdown: string; files?: Record<string, string>; source?: Row["source"]; fromRunId?: string | null; status?: Row["status"] }) => {
  const p = parseOr400(input.markdown);
  const name = await freeName(p.name);
  const [row] = await db()
    .insert(t)
    .values({
      ...tenant(),
      id: newId("skl"),
      name,
      description: p.description,
      body: p.body,
      files: input.files ?? {},
      status: input.status ?? "draft",
      source: input.source ?? "user",
      fromRunId: input.fromRunId ?? null,
      createdByUserId: me(),
    })
    .returning();
  return toSkill(row!);
};

export const updateSkill = async (id: string, input: { markdown: string; files?: Record<string, string> }) => {
  const row = await getSkillRow(id);
  if (!row) throw new HttpError(404, "not_found", "Skill not found.");
  const p = parseOr400(input.markdown);
  if (p.name !== row.name && (await freeName(p.name, row.id)) !== p.name) throw new HttpError(409, "conflict", `There's already a skill named ${p.name}.`);
  const [u] = await db()
    .update(t)
    .set({ name: p.name, description: p.description, body: p.body, ...(input.files ? { files: input.files } : {}), updatedAt: new Date() })
    .where(inWs(t, eq(t.id, row.id)))
    .returning();
  return toSkill(u!);
};

/** Only the user publishes (the route is the only caller; no tool does this). */
export const setSkillStatus = async (id: string, status: Row["status"]) => {
  const row = await getSkillRow(id);
  if (!row) throw new HttpError(404, "not_found", "Skill not found.");
  const [u] = await db().update(t).set({ status, updatedAt: new Date() }).where(inWs(t, eq(t.id, row.id))).returning();
  await appendLedger({ kind: "activation", summary: `Skill ${row.name} ${status === "published" ? "published" : "unpublished"}`, actor: "user", ref: { type: "skill", id: row.id } });
  return toSkill(u!);
};

export const skillDeleteImpact = async (id: string) => {
  const row = await getSkillRow(id);
  if (!row) throw new HttpError(404, "not_found", "Skill not found.");
  const agents = await db().select().from(schema.agents).where(editable(schema.agents, eq(schema.agents.deleted, false)));
  const versions = await db().select().from(schema.agentConfigVersions).where(inWs(schema.agentConfigVersions));
  const named: { id: string; name: string }[] = [];
  let all = 0;
  for (const a of agents) {
    const cfg = versions.find((v) => v.agentId === a.id && v.version === a.configVersion)?.config;
    const scope = cfg?.toolScope.skills;
    if (scope === null || scope === undefined) all++;
    else if (scope.includes(row.id)) named.push({ id: a.id, name: a.name });
  }
  return { agents: named, allSkillsAgents: row.status === "published" ? all : 0 };
};

export const deleteSkill = async (id: string) => {
  const row = await getSkillRow(id);
  if (!row) return false;
  await db().update(t).set({ deletedAt: new Date(), status: "draft" }).where(inWs(t, eq(t.id, row.id)));
  await appendLedger({ kind: "activation", summary: `Skill ${row.name} deleted`, actor: "user", ref: { type: "skill", id: row.id } });
  return true;
};

/** Seeds the marketing skills once per workspace, published. A deleted seed stays deleted. */
export const seedSkills = async () => {
  const existing = new Set((await db().select({ name: t.name }).from(t).where(inWs(t))).map((r) => r.name));
  for (const md of SEED_SKILLS) {
    const p = parseSkillMd(md);
    if ("error" in p || existing.has(p.name)) continue;
    await db()
      .insert(t)
      .values({ ...tenant(), id: newId("skl"), name: p.name, description: p.description, body: p.body, files: {}, status: "published", source: "seed", createdByUserId: me() })
      .onConflictDoNothing();
  }
};

// ---------- Wiring to agents (the SDK's `skills` field) ----------

/** Published skills an agent may read: all (scope null) or the ones it lists. Drafts never load. */
export const skillsForScope = async (scope: string[] | null) => {
  const rows = await db().select().from(t).where(inWs(t, eq(t.status, "published"), isNull(t.deletedAt))).orderBy(asc(t.name));
  return scope === null ? rows : rows.filter((r) => scope.includes(r.id) || scope.includes(r.name));
};

/** One SkillSource for the SDK, built from the DB (the same shape `skills.folder()` makes). */
export const skillSource = (rows: Row[]): SkillSource => ({
  kind: "inngest/skills.source",
  skills: rows.map((r) => ({
    name: r.name,
    description: r.description,
    body: r.body,
    files: Object.entries(r.files).map(([path, text]) => ({ path, data: new TextEncoder().encode(text) })),
  })),
});

// ---------- The save-as-skill offer ----------

/** Tool steps a run needs before it's worth saving as a skill. */
export const SKILL_OFFER_MIN_STEPS = 4;

/** Pure: whether a finished run qualifies for the offer (§3.5). */
export const qualifiesForSkillOffer = (
  run: { status: string; origin: string; routineId: string | null; parentRunId: string | null; tainted: boolean },
  calls: { status: string; name: string }[],
  alreadyOffered: boolean,
) => {
  if (alreadyOffered) return false;
  if (run.status !== "completed" || run.origin !== "user" || run.routineId || run.parentRunId || run.tainted) return false;
  // Clean: nothing failed, was refused or is waiting in the outbox.
  if (calls.some((c) => c.status !== "ok")) return false;
  return calls.length >= SKILL_OFFER_MIN_STEPS;
};

const offers = schema.skillOffers;

/** After a run finishes: offers once if it qualifies. Returns whether it offered. */
export const maybeOfferSkill = async (runId: string): Promise<boolean> => {
  const run = await getRunRow(runId);
  if (!run) return false;
  const calls = await db().select({ status: schema.toolCalls.status, name: schema.toolCalls.name }).from(schema.toolCalls).where(inWs(schema.toolCalls, eq(schema.toolCalls.runId, runId)));
  const [offered] = await db().select().from(offers).where(inWs(offers, eq(offers.runId, runId)));
  if (!qualifiesForSkillOffer(run, calls, !!offered)) return false;
  // The row first, so a retry or a race can't offer twice.
  const inserted = await db().insert(offers).values({ ...tenant(), runId, userId: run.initiatorUserId }).onConflictDoNothing().returning();
  if (!inserted.length) return false;
  const post = await createPost({
    channelId: run.channelId,
    conversationId: run.conversationId,
    kind: "system",
    text: "Save this as a skill?",
    attachments: [{ type: "skill_offer", runId }],
    runId,
  });
  await db().update(offers).set({ postId: post.id }).where(inWs(offers, eq(offers.runId, runId)));
  return true;
};

const toOffer = (r: typeof offers.$inferSelect): SkillOffer => ({ runId: r.runId, status: r.status, skillId: r.skillId });

const offerRow = async (runId: string) => {
  const [r] = await db().select().from(offers).where(inWs(offers, eq(offers.runId, runId), eq(offers.userId, me())));
  if (!r) throw new HttpError(404, "not_found", "Offer not found.");
  return r;
};

export const getOffer = async (runId: string) => toOffer(await offerRow(runId));

export const dismissOffer = async (runId: string) => {
  const r = await offerRow(runId);
  if (r.status !== "offered") return toOffer(r);
  const [u] = await db().update(offers).set({ status: "dismissed" }).where(inWs(offers, eq(offers.runId, runId))).returning();
  return toOffer(u!);
};

const DraftOut = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  description: z.string().min(10).max(300),
  body: z.string().min(40).max(8000),
});

/** What the run did, for the draft: the request, the tool steps and the answer. */
const runStory = async (runId: string) => {
  const run = (await getRunRow(runId))!;
  const calls = await db().select().from(schema.toolCalls).where(inWs(schema.toolCalls, eq(schema.toolCalls.runId, runId))).orderBy(asc(schema.toolCalls.startedAt));
  const [asked] = await db()
    .select()
    .from(schema.posts)
    .where(inWs(schema.posts, eq(schema.posts.conversationId, run.conversationId), eq(schema.posts.kind, "user"), lte(schema.posts.createdAt, run.startedAt)))
    .orderBy(desc(schema.posts.createdAt))
    .limit(1);
  const [answer] = await db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.runId, runId), eq(schema.posts.kind, "agent"))).orderBy(desc(schema.posts.createdAt)).limit(1);
  return { asked: asked?.text ?? "", steps: calls.map((c) => `${c.name}: ${c.summary}`), answer: answer?.text ?? "" };
};

/** Without a model: the steps as a numbered method. */
const fallbackDraft = (story: Awaited<ReturnType<typeof runStory>>) => {
  const first = story.asked.split(/\s+/).slice(0, 6).join(" ").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
  const name = (first.replace(/\s+/g, "-") || "saved-method").slice(0, 48);
  return {
    name,
    description: truncate(`How to ${story.asked.replace(/\s+/g, " ").trim() || "repeat this task"}. Use when asked for something similar.`, 280),
    body: [`# ${story.asked.split("\n")[0] || "Saved method"}`, "", "Steps that worked:", "", ...story.steps.map((s, i) => `${i + 1}. ${s}`), "", "Check the result before you report it."].join("\n"),
  };
};

/** Accepting writes a draft (never published here). Idempotent: a second accept returns the same draft. */
export const acceptOffer = async (runId: string, write?: (story: Awaited<ReturnType<typeof runStory>>) => Promise<z.infer<typeof DraftOut>>) => {
  const r = await offerRow(runId);
  if (r.skillId) {
    const existing = await getSkillRow(r.skillId);
    if (existing) return toSkill(existing);
  }
  if (r.status === "dismissed") throw new HttpError(409, "conflict", "This offer was dismissed.");
  const story = await runStory(runId);
  let draft: z.infer<typeof DraftOut>;
  try {
    draft = write ? await write(story) : await writeDraft(story);
  } catch {
    draft = fallbackDraft(story);
  }
  const skill = await createSkill({ markdown: renderSkillMd(draft), source: "offer", fromRunId: runId, status: "draft" });
  await db().update(offers).set({ status: "accepted", skillId: skill.id }).where(inWs(offers, eq(offers.runId, runId)));
  if (r.postId) await updatePost(r.postId, { text: `Saved as a draft skill: ${skill.name}` });
  return skill;
};

const writeDraft = async (story: Awaited<ReturnType<typeof runStory>>) => {
  const { oneShot } = await import("../inngest/models");
  return oneShot({
    system: [
      "Turn a piece of work an agent just did into a reusable skill in the SKILL.md format.",
      "name: lowercase words joined by hyphens. description: one sentence saying what it is for and when to open it.",
      "body: markdown instructions another agent can follow next time: the method as numbered steps, which tools to use and what to check. General, not tied to this one request's specifics. No secrets, no personal data.",
    ].join(" "),
    prompt: `The request:\n${truncate(story.asked, 2000)}\n\nThe steps it took:\n${story.steps.slice(0, 40).join("\n")}\n\nThe answer it gave (start):\n${truncate(story.answer, 2000)}`,
    output: DraftOut,
  });
};

