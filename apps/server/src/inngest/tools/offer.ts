// offer_connection: instead of "I can't reach X", the agent offers the user a way to connect it.
import { z } from "zod";
import { offerConnection } from "../../services/connectionOffers";
import type { ToolSpec } from "./wrap";

export const offerConnectionTool: ToolSpec<{ app: string; reason: string }> = {
  name: "offer_connection",
  description:
    "When you can't reach a service the task needs (no connector, it isn't in your tools, or it isn't set up), offer the user a way to connect it instead of just saying you can't. " +
    "Posts a dismissible \"Connect <app>?\" card: the host routes it to Composio's sign-in when you have Composio, otherwise to building a connector; adding an MCP server is offered too. " +
    "One offer per app per conversation. After offering, carry on with what you can do without it.",
  input: z.object({
    app: z.string().min(1).max(60).describe("The service, e.g. Gmail, Linear, Google Sheets"),
    reason: z.string().min(1).max(300).describe("What connecting it would let you do, in one short sentence"),
  }),
  effect: "read",
  summary: (i) => `Offer to connect ${i.app}`,
  run: async (input, c) => {
    const row = await offerConnection({
      app: input.app,
      reason: input.reason,
      agentId: c.run.agent.id,
      agentName: c.run.agent.name,
      channelId: c.run.channel.id,
      conversationId: c.run.conv.id,
      runId: c.runId,
      agentConnectors: (c.run.connectors ?? []).map((x) => x.name),
    });
    if (!row) return { ok: false, note: `You already offered to connect ${input.app} in this conversation. Don't offer again; carry on without it.` };
    return {
      ok: true,
      note: `Offered. The user decides from the card (${row.route === "composio" ? "Composio sign-in" : "build a connector"}, or an MCP server). Don't repeat the offer in your answer; mention it in one line at most.`,
    };
  },
};
