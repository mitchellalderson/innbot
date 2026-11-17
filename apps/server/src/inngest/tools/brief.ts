// brief_team: keep the team aligned without waiting on anyone. The Chief of Staff (or any agent, for
// the colleagues on its roster) sends a briefing to several agents at once. Each lands in that
// agent's own chat, so it can take it on board: update its plans, routines, docs or memory. The
// caller's chat shows one "Messaged … N agents" line. Replies, when asked for, come back as
// "Message from …" cards. Use delegate instead when you need work done and a result back.
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/client";
import { WAKE_MAX_HOPS } from "../../lib/routing";
import { createPost } from "../../services/channels";
import { startAgentWork } from "../../services/dispatch";
import { getRunRow } from "../../services/runs";
import { handTargets } from "../context";
import { toolError, type ToolSpec } from "./wrap";

const MAX_AGENTS = 8;
const MAX_BRIEFINGS_PER_RUN = 3;

const BriefInput = z.object({
  agents: z.array(z.string()).min(1).describe('@slugs of the agents to brief, or ["all"] for everyone on your roster'),
  message: z.string().min(1).max(4000).describe("The briefing: the decision or context, why, and what changes for them"),
  now: z
    .boolean()
    .default(false)
    .describe("Wake them now to act on it. Default: no; they read it at the start of their next run, which is usually enough"),
  wantReply: z.boolean().default(false).describe("Ask each to reply now (wakes them; replies come back to you). Default: no reply needed"),
});

export const briefTeam: ToolSpec<z.infer<typeof BriefInput>> = {
  name: "brief_team",
  description:
    "Let teammates know about a decision, a change of plan or new context, so the team stays aligned. Each gets it in its own chat and takes it on board at its next run (or now, with now=true). Doesn't wait for anyone; use delegate when you need work done and a result back.",
  input: BriefInput,
  effect: "read", // coordination between agents never asks (§2.7)
  summary: (i) => `Brief ${i.agents.join(", ")}: ${i.message.slice(0, 50)}`,
  run: async (input, c) => {
    if (c.run.data.parent) return toolError("Sub-agents and hand-offs can't brief the team.");
    const hops = c.run.data.hops + 1;
    if (hops > WAKE_MAX_HOPS) return toolError(`That would be more than ${WAKE_MAX_HOPS} agent-to-agent hops from the user's message.`);
    const used = await db()
      .select({ id: schema.toolCalls.id })
      .from(schema.toolCalls)
      .where(and(eq(schema.toolCalls.runId, c.runId), eq(schema.toolCalls.name, "brief_team")));
    if (used.length > MAX_BRIEFINGS_PER_RUN) return toolError(`You've already sent ${MAX_BRIEFINGS_PER_RUN} briefings in this run.`);

    const roster = await handTargets(c.run);
    const wantAll = input.agents.some((a) => a.toLowerCase() === "all");
    const slugs = input.agents.map((a) => a.replace(/^@/, "").toLowerCase());
    const targets = wantAll ? roster : roster.filter((a) => slugs.includes(a.slug));
    const unknown = wantAll ? [] : slugs.filter((s) => !roster.some((a) => a.slug === s));
    if (!targets.length) return toolError(`None of those are on your roster: ${input.agents.join(", ")}.`);
    if (targets.length > MAX_AGENTS) return toolError(`Brief at most ${MAX_AGENTS} agents at once.`);

    const run = await getRunRow(c.runId);
    const wake = input.now || input.wantReply;
    for (const t of targets) {
      if (!wake) {
        // Left in their chat as a message from the sender; they read it at the start of their next run.
        await createPost({
          channelId: t.dmChannelId,
          kind: "agent",
          authorAgentId: c.run.agent.id,
          text: input.message,
          runId: c.runId,
          tainted: !!run?.tainted,
        });
        continue;
      }
      await startAgentWork({
        agentId: t.id,
        channelId: t.dmChannelId,
        text:
          `${c.run.agent.name} briefed you${input.wantReply ? " and asked for a reply" : ""}:\n\n${input.message}\n\n` +
          `Take it on board: update your plans, routines, docs or memory where it changes your work. ` +
          (input.wantReply ? "Then reply briefly." : "No reply is needed unless something conflicts; acknowledge in one line."),
        postId: null,
        from: "agent",
        fromAgentId: c.run.agent.id,
        tainted: !!run?.tainted,
        hops,
        ...(input.wantReply ? { replyTo: { channelId: c.run.channel.id, agentId: c.run.agent.id } } : {}),
      });
    }
    await createPost({
      channelId: c.run.channel.id,
      kind: "system",
      text: `Messaged ${targets.map((t) => t.name).join(", ")}`,
      runId: c.runId,
      attachments: [{ type: "agents_messaged", agentIds: targets.map((t) => t.id), wantReply: input.wantReply, woken: wake }],
    });
    return {
      ok: true,
      briefed: targets.map((t) => `@${t.slug}`),
      ...(unknown.length ? { notOnRoster: unknown.map((s) => `@${s}`) } : {}),
      note: input.wantReply
        ? "Their replies will come back to you as they finish."
        : wake
          ? "They're taking it on board now, in their own chats."
          : "Each will see it at the start of its next run.",
    };
  },
};
