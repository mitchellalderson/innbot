import { describe, expect, it } from "vitest";
import type { AgentSummary as Agent, Person } from "@innbot/shared";
import { mentionOptions } from "../lib/mentions";

const agent = (id: string, slug: string, name: string) => ({ id, slug, name, archived: false }) as Agent;
const person = (id: string, handle: string, name: string, isYou = false) => ({ id, handle, name, isYou }) as Person;

describe("@ suggestions", () => {
  const agents = [agent("a1", "scout", "Scout"), agent("a2", "analyst", "Analyst"), agent("a3", "strategist", "Strategist")];
  const people = [person("u1", "mitch", "Mitch", true), person("u2", "alice", "Alice"), person("u3", "sam", "Sam"), person("u4", "sara", "Sara")];

  it("lists channel agents, then people here (not you), then other agents", () => {
    const o = mentionOptions("", agents, ["a2"], people, ["u1", "u2", "u4"]);
    expect(o.map((x) => x.handle)).toEqual(["analyst", "alice", "sara", "scout", "strategist"]);
  });

  it("matches people by handle or name and leaves out people not in the channel", () => {
    const o = mentionOptions("s", agents, ["a1"], people, ["u1", "u4"]);
    expect(o.map((x) => `${x.kind}:${x.handle}`)).toEqual(["agent:scout", "person:sara", "agent:strategist"]);
  });
});
