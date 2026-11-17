// Who answers a post, and who can wake whom (spec §2.3). Pure: the caller loads the facts.

export const WAKE_MAX_HOPS = 2;
export const WAKE_MAX_PER_HOUR = 6;
export const ROUTER_MAX_PICKS = 3;

export interface RoutingChannel {
  kind: "home" | "dm" | "topic";
  ownerAgentId: string | null; // home/dm owner
  leadAgentId: string | null;
  defaultAgentId: string;
  memberIds: string[];
  agentWakes: boolean;
  letAgentsDecide: boolean;
  /** People in the channel (accounts phase 2). With more than one, agents answer only when @mentioned (§13). */
  people?: number;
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
  /** True when "let agents decide" picked the recipients. */
  routed: boolean;
}

/**
 * @param wakesLastHour agent-started runs in this channel in the past hour.
 * @param routerPick result of the fast routing call, or null if it failed / was not run.
 */
export const decideRecipients = (
  ch: RoutingChannel,
  post: RoutingPost,
  wakesLastHour: number,
  routerPick: string[] | null = null,
): RoutingDecision => {
  const out: RoutingDecision = { wake: [], blocked: [], joins: [], routed: false };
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
    if (ch.letAgentsDecide && routerPick && routerPick.length > 0) {
      const picks = [...new Set(routerPick)].filter((id) => ch.memberIds.includes(id)).slice(0, ROUTER_MAX_PICKS);
      if (picks.length > 0) {
        out.routed = true;
        for (const id of picks) out.wake.push({ agentId: id, hops: 0 });
        return out;
      }
    }
    out.wake.push({ agentId: ch.leadAgentId ?? ch.defaultAgentId, hops: 0 });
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
