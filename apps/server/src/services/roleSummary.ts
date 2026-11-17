// A one-line summary of an agent's role, for the channel relevance check when the agent has no
// short description. Made once per role (when it's saved, or the first time it's missing), never
// per message.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db/client";
import { inWs } from "../db/scope";
import { sha256 } from "../lib/crypto";
import { oneShot } from "../inngest/models";

export const roleHash = (role: string) => sha256(role.trim());

/** Without a model: the role's first sentence, cut short. */
export const roleFallback = (role: string) => (role.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "").slice(0, 140);

const inFlight = new Set<string>();

/** Writes the summary for this role. Best effort: a failure leaves the fallback in use. */
export const summariseRole = async (agentId: string, role: string) => {
  const hash = roleHash(role);
  if (!role.trim() || inFlight.has(`${agentId}:${hash}`)) return;
  inFlight.add(`${agentId}:${hash}`);
  try {
    const out = await oneShot({
      system: "Summarise what this AI agent does in one line of at most 15 words, like a job title plus focus. No greetings, tone or rules.",
      prompt: role.slice(0, 6000),
      output: z.object({ summary: z.string().min(3).max(200) }),
      reasoning: false,
      maxTokens: 100,
    });
    await db().update(schema.agents).set({ roleSummary: out.summary.trim(), roleSummaryHash: hash }).where(inWs(schema.agents, eq(schema.agents.id, agentId)));
  } catch {
    // keep the fallback
  } finally {
    inFlight.delete(`${agentId}:${hash}`);
  }
};
