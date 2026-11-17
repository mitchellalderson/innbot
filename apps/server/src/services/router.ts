// Relevance routing in topic channels (§2.3): one fast-model call per user message says which
// member agents it is relevant to. The host decides who actually replies (lib/routing.ts).
import { inArray } from "drizzle-orm";
import { db, schema } from "../db/client";
import { usable } from "../db/scope";
import { decide, yes } from "../inngest/decisions";
import type { RelevancePick } from "../lib/routing";
import { configAt } from "./agents";
import { roleFallback, roleHash, summariseRole } from "./roleSummary";

export interface RosterEntry {
  id: string;
  slug: string;
  name: string;
  /**
   * What the agent does, in one line: its short description, else a stored one-line summary of
   * its role. Never the role itself: that's the full persona prompt, and its greetings and rules
   * mislead the check.
   */
  about: string;
  /** The Chief of Staff (default agent): picked only for planning or cross-team asks. */
  chief?: boolean;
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
        let about = r.description?.trim() ?? "";
        if (!about) {
          const role = cfg?.role ?? "";
          if (r.roleSummary && r.roleSummaryHash === roleHash(role)) about = r.roleSummary;
          else {
            // No summary for this role yet (made before summaries, or it failed): make one in the
            // background and use the role's first sentence this once.
            about = roleFallback(role);
            if (role.trim()) void summariseRole(r.id, role);
          }
        }
        return { id: r.id, slug: r.slug, name: r.name, about: about.slice(0, 200), chief: r.isDefault, quiet: cfg?.replyWhenRelevant === false };
      }),
  );
};

/** The probability a decision model gives an agent → our 1–3 relevance score. */
const scoreOf = (p: number) => (p >= 0.6 ? 3 : p >= 0.35 ? 2 : 1);
/** Below this, an agent isn't relevant at all ("every relevant agent" mode reads the rest). */
const MIN_PROBABILITY = 0.2;
/** "Social listening: what people say…" → "Social listening", for the "Sent to @x (why)" line. */
const shortWhy = (about: string) => (about.split(/[:.]/)[0] ?? "").trim().split(/\s+/).slice(0, 5).join(" ").slice(0, 60) || "fits their role";

/**
 * Which of the candidates the message is relevant to, most relevant first. One decision-model call
 * (`decide`, ~0.3s): a choice between the agents' short descriptions and "none", plus, when the
 * channel has a reply rule, a yes/no on whether the message meets it. Null when the call fails or
 * times out (the caller falls back to the lead); [] when it fits nobody.
 */
export const pickRelevant = async (
  text: string,
  candidates: RosterEntry[],
  timeoutMs = RELEVANCE_TIMEOUT_MS,
  /** The channel's plain-English reply rule, if any: applied as well as the roles. */
  rule?: string | null,
  /** The last few posts before this one ("slug: text"), so a follow-up goes to who it follows. */
  recent: string[] = [],
): Promise<RelevancePick[] | null> => {
  if (candidates.length === 0) return null;
  const criteria: Record<string, string> = {};
  for (const c of candidates) criteria[c.slug] = c.chief ? `Coordinates the team: planning and cross-team asks only. ${c.about}`.trim() : c.about || c.name;
  criteria.none = "Small talk, or nothing for any of these agents in particular.";
  const ruleText = rule?.trim().slice(0, 500);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const d = await Promise.race([
      decide({
        state: recent.length ? `Recent conversation:\n${recent.join("\n")}\n\nNew message:\n${text.slice(0, 4000)}` : text.slice(0, 4000),
        questions: {
          reply: {
            type: "choice",
            instructions: recent.length
              ? "Which agent in this team channel should reply to the new message? If it answers or follows up on something an agent just said or asked, pick that agent."
              : "Which agent in this team channel should reply to the message?",
            criteria,
          },
          ...(ruleText ? { rule: { type: "noul" as const, instructions: `Does the message meet this channel's reply rule: "${ruleText}"?` } } : {}),
        },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("relevance call timed out")), timeoutMs);
      }),
    ]);
    const reply = d.answers.reply;
    if (!reply || reply.type !== "choice") return null;
    if (ruleText) {
      const r = (d.answers as Record<string, { type: string; noul?: number } | undefined>).rule;
      if (r?.type === "noul" && !yes(r)) return [];
    }
    if (reply.choice === "none") return [];
    // The top choice first; other agents by probability ("every relevant agent" mode uses them).
    const probs = reply.probabilities ?? { [reply.choice]: reply.confidence ?? 1 };
    return Object.entries(probs)
      .filter(([slug, p]) => slug !== "none" && (slug === reply.choice || p >= MIN_PROBABILITY))
      .sort(([a, pa], [b, pb]) => (a === reply.choice ? -1 : b === reply.choice ? 1 : pb - pa))
      .flatMap(([slug, p]) => {
        const c = candidates.find((x) => x.slug === slug);
        return c ? [{ agentId: c.id, score: slug === reply.choice ? Math.max(2, scoreOf(p)) : scoreOf(p), reason: shortWhy(c.about) }] : [];
      });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
