// Relevance routing in topic channels (§2.3): one fast-model call per user message says which
// member agents it is relevant to. The host decides who actually replies (lib/routing.ts).
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db/client";
import { usable } from "../db/scope";
import { oneShot } from "../inngest/models";
import type { RelevancePick } from "../lib/routing";
import { configAt } from "./agents";

export interface RosterEntry {
  id: string;
  slug: string;
  name: string;
  role: string;
  /** "Reply when relevant" is off: it replies only when @mentioned. */
  quiet: boolean;
}

/** A bounded call: past this, the lead answers instead. */
export const RELEVANCE_TIMEOUT_MS = 8000;

/** The channel's member agents you can use, with what the relevance call needs. */
export const channelRoster = async (memberIds: string[]): Promise<RosterEntry[]> => {
  if (memberIds.length === 0) return [];
  const rows = await db().select().from(schema.agents).where(usable(schema.agents, inArray(schema.agents.id, memberIds)));
  return Promise.all(
    rows
      .filter((r) => !r.archived && !r.deleted)
      .map(async (r) => {
        const cfg = await configAt(r.id, r.configVersion);
        return { id: r.id, slug: r.slug, name: r.name, role: (cfg?.role ?? r.description ?? "").slice(0, 400), quiet: cfg?.replyWhenRelevant === false };
      }),
  );
};

const Answer = z.object({
  agents: z
    .array(z.object({ slug: z.string(), score: z.number().int().min(1).max(3), reason: z.string() }))
    .max(10),
});

/**
 * Which of the candidates the message is relevant to, most relevant first. Null when the call
 * fails or times out (the caller falls back to the lead); [] when it fits nobody.
 */
export const pickRelevant = async (
  text: string,
  candidates: RosterEntry[],
  timeoutMs = RELEVANCE_TIMEOUT_MS,
  /** The channel's plain-English reply rule, if any: applied as well as the roles. */
  rule?: string | null,
): Promise<RelevancePick[] | null> => {
  if (candidates.length === 0) return null;
  const roster = candidates.map((c) => `- ${c.slug} (${c.name}): ${c.role || "no role written yet"}`);
  const ruleText = rule?.trim()
    ? ` This channel has a reply rule set by the user: "${rule.trim().slice(0, 500)}". Apply it as well as the roles: if the message doesn't meet the rule, list none; if it does, list the agents whose role fits it best.`
    : "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const out = await Promise.race([
      oneShot({
        system:
          "You decide which agents in a team channel a new message is relevant to. List only agents whose role clearly fits it, " +
          "with a score (3 = squarely their job, 2 = they can help, 1 = loosely related) and a short reason of a few words. " +
          "List none if the message fits nobody in particular." +
          ruleText,
        prompt: `Agents:\n${roster.join("\n")}\n\nMessage:\n${text.slice(0, 4000)}`,
        output: Answer,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("relevance call timed out")), timeoutMs);
      }),
    ]);
    return out.agents.flatMap((a) => {
      const c = candidates.find((x) => x.slug === a.slug.replace(/^@/, "").toLowerCase());
      return c ? [{ agentId: c.id, score: a.score, reason: a.reason.trim().slice(0, 80) }] : [];
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
