// What the composer's @ list offers: agents in the channel, then people in it, then other agents
// (who join when mentioned in a topic). People can't join by being mentioned, so only those here show.
import type { AgentSummary as Agent, Person } from "@innbot/shared";

export type MentionOption =
  | { kind: "agent"; id: string; handle: string; agent: Agent; member: boolean }
  | { kind: "person"; id: string; handle: string; person: Person };

export function mentionOptions(
  query: string,
  agents: Agent[],
  memberAgentIds: string[],
  people: Person[],
  memberUserIds: string[],
  limit = 8,
): MentionOption[] {
  const q = query.toLowerCase();
  const starts = (...s: string[]) => s.some((x) => x.toLowerCase().startsWith(q));
  const matched = agents.filter((a) => !a.archived && starts(a.slug, a.name));
  const agent = (a: Agent, member: boolean): MentionOption => ({ kind: "agent", id: a.id, handle: a.slug, agent: a, member });
  const here = people.filter((p) => !p.isYou && memberUserIds.includes(p.id) && starts(p.handle, p.name));
  return [
    ...matched.filter((a) => memberAgentIds.includes(a.id)).map((a) => agent(a, true)),
    ...here.map((p): MentionOption => ({ kind: "person", id: p.id, handle: p.handle, person: p })),
    ...matched.filter((a) => !memberAgentIds.includes(a.id)).map((a) => agent(a, false)),
  ].slice(0, limit);
}
