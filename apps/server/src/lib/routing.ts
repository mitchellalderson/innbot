// Who answers a post, and who can wake whom (spec §2.3). Pure: the caller loads the facts.

export const WAKE_MAX_HOPS = 2;
export const WAKE_MAX_PER_HOUR = 6;
/** At most this many agents reply to one message in "every relevant agent" mode. */
export const ROUTER_MAX_PICKS = 3;

export type ReplyMode = "one" | "every";

/** One agent the relevance call found the message relevant to. Higher score = more relevant (1–3). */
export interface RelevancePick {
  agentId: string;
  score: number;
  reason: string;
}

export interface RoutingChannel {
  kind: "home" | "dm" | "topic";
  ownerAgentId: string | null; // home/dm owner
  leadAgentId: string | null;
  defaultAgentId: string;
  memberIds: string[];
  agentWakes: boolean;
  /** Who replies when nobody is mentioned: the most relevant member, or each relevant one (≤ 3). */
  replyMode: ReplyMode;
  /** Members that turned "Reply when relevant" off: they reply only when @mentioned. */
  quietIds?: string[];
  /** People in the channel (accounts phase 2). With more than one, agents answer only when @mentioned (§13). */
  people?: number;
  /**
   * The channel has a plain-English reply rule, applied by the relevance call. Then a call that
   * fits nobody means "no reply" rather than "the lead answers". A failed call still falls back.
   */
  hasReplyRule?: boolean;
}

export interface RoutingPost {
  from: "user" | "agent" | "routine" | "subagent" | "system";
  authorAgentId: string | null;
  mentions: string[];
  /** Agent-to-agent hops of the post itself (a user's post is 0). */
  hops: number;
  /** Agent the user quoted, which chooses who answers when nobody is mentioned. */
  quotedAgentId?: string | null;
}

export interface RoutingDecision {
  wake: { agentId: string; hops: number }[];
  blocked: { agentId: string; reason: string }[];
  /** Agents that must be added to the channel first. */
  joins: string[];
  /** True when the relevance call picked the recipients (not the fallback). */
  routed: boolean;
  /** Why each routed agent was picked, from the relevance call. */
  reasons: Record<string, string>;
  /** Nobody replies because the message is outside the channel's reply rule. */
  outsideRule?: boolean;
  /** Nobody replies because the relevance call found nothing here for any agent (small talk, off-topic). */
  nothingFit?: boolean;
}

/**
 * @param wakesLastHour agent-started runs in this channel in the past hour.
 * @param picks result of the relevance call, or null if it failed / was not run.
 */
export const decideRecipients = (
  ch: RoutingChannel,
  post: RoutingPost,
  wakesLastHour: number,
  picks: RelevancePick[] | null = null,
): RoutingDecision => {
  const out: RoutingDecision = { wake: [], blocked: [], joins: [], routed: false, reasons: {} };
  const mentions = [...new Set(post.mentions)];

  if (post.from === "system") return out;

  if (post.from === "user") {
    // The user's mentions always wake.
    if (mentions.length > 0) {
      for (const id of mentions) {
        out.wake.push({ agentId: id, hops: 0 });
        if (ch.kind === "topic" && !ch.memberIds.includes(id)) out.joins.push(id);
      }
      return out;
    }
    if (ch.kind !== "topic") {
      out.wake.push({ agentId: ch.ownerAgentId ?? ch.defaultAgentId, hops: 0 });
      return out;
    }
    // Several people talking: nobody's agent butts in unless asked by name (no lead, quote or router).
    if ((ch.people ?? 1) > 1) return out;
    if (post.quotedAgentId && ch.memberIds.includes(post.quotedAgentId)) {
      out.wake.push({ agentId: post.quotedAgentId, hops: 0 });
      return out;
    }
    const quiet = new Set(ch.quietIds ?? []);
    const seen = new Set<string>();
    const fit = (picks ?? []).filter((p) => {
      if (seen.has(p.agentId) || !ch.memberIds.includes(p.agentId) || quiet.has(p.agentId)) return false;
      seen.add(p.agentId);
      return true;
    });
    if (fit.length > 0) {
      // Most relevant first; the lead wins ties, then the model's order.
      const ranked = fit
        .map((p, i) => ({ p, i }))
        .sort((a, b) => b.p.score - a.p.score || Number(b.p.agentId === ch.leadAgentId) - Number(a.p.agentId === ch.leadAgentId) || a.i - b.i)
        .map((x) => x.p)
        .slice(0, ch.replyMode === "every" ? ROUTER_MAX_PICKS : 1);
      out.routed = true;
      for (const p of ranked) {
        out.wake.push({ agentId: p.agentId, hops: 0 });
        out.reasons[p.agentId] = p.reason;
      }
      return out;
    }
    // The channel's rule was applied and the message is outside it: nobody replies.
    if (ch.hasReplyRule && picks !== null) {
      out.outsideRule = true;
      return out;
    }
    // The call answered and nothing fits any agent: nobody is forced to reply, not even the lead.
    if (picks !== null) {
      out.nothingFit = true;
      return out;
    }
    // The call failed or wasn't needed (only the lead could answer): the lead answers, unless it only
    // replies when @mentioned.
    const fallback = ch.leadAgentId ?? ch.defaultAgentId;
    if (!quiet.has(fallback)) out.wake.push({ agentId: fallback, hops: 0 });
    return out;
  }

  // An agent, routine or sub-agent post. Mentions are visible; they wake only when the switch is on.
  const targets = mentions.filter((id) => id !== post.authorAgentId); // never wakes itself; deduped above
  if (targets.length === 0 || !ch.agentWakes) return out;

  const hops = post.hops + 1;
  let budget = WAKE_MAX_PER_HOUR - wakesLastHour;
  for (const id of targets) {
    if (hops > WAKE_MAX_HOPS) {
      out.blocked.push({ agentId: id, reason: `limit of ${WAKE_MAX_HOPS} agent-to-agent hops` });
      continue;
    }
    if (budget <= 0) {
      out.blocked.push({ agentId: id, reason: `limit of ${WAKE_MAX_PER_HOUR} agent-started runs per hour` });
      continue;
    }
    budget--;
    out.wake.push({ agentId: id, hops });
    if (ch.kind === "topic" && !ch.memberIds.includes(id)) out.joins.push(id);
  }
  return out;
};

/** Finds @slug mentions in text and maps them to agent ids. Where two agents share a slug, the first listed wins. */
export const parseMentions = (text: string, agents: { id: string; slug: string }[]): string[] => {
  const bySlug = new Map<string, string>();
  for (const a of agents) if (!bySlug.has(a.slug.toLowerCase())) bySlug.set(a.slug.toLowerCase(), a.id);
  const ids: string[] = [];
  for (const m of text.matchAll(/(^|[^\w@])@([a-z0-9][a-z0-9_-]{0,40})/gi)) {
    const id = bySlug.get(m[2]!.toLowerCase());
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
};
