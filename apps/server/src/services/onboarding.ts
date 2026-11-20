// Onboarding: a member's first time in a workspace seeds their team (Chief of Staff, the marketing
// specialists, #marketing, paused routines, living docs) and the workspace's built-in connectors, then
// the welcome below runs if they already have a model.
//
// First-run welcome: the first time innbot has a model and Home is still empty, the Chief of Staff
// introduces itself and the team (a real run, so it speaks in its own voice and knows the real
// roster). Runs at boot, and again right after a model provider is connected. Never repeats: once
// Home has any post, there's nothing to do.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs } from "../db/scope";
import { seed } from "../seed/seed";
import { modelReady } from "../inngest/models";
import { defaultAgentRow } from "./agents";
import { startAgentWork } from "./dispatch";

const WELCOME = [
  "This is the user's very first time in innbot, and Home is empty. Write the welcome they see first.",
  "In a few short paragraphs: who you are as their Chief of Staff and how you work with them (they tell you what they want; you plan it, hand parts to the team and bring back one answer).",
  "Then introduce each agent you can hand work to, one line each: what they're for and one example of something to ask them.",
  "Mention the #marketing channel and the two living docs (Positioning brief, Audience insights), and that work keeps going when the window is closed.",
  "If nobody has said what the organisation does yet, ask in one line what it does and what this workspace is for, so you can tell every agent.",
  "End with one concrete first thing to try. Keep it warm, plain and short. Don't use tools for this.",
].join(" ");

export const maybeWelcome = async (): Promise<boolean> => {
  if (!(await modelReady())) return false;
  const chief = await defaultAgentRow();
  if (!chief) return false;
  const [anyPost] = await db().select({ id: schema.posts.id }).from(schema.posts).where(inWs(schema.posts, eq(schema.posts.channelId, chief.dmChannelId))).limit(1);
  if (anyPost) return false;
  await startAgentWork({
    agentId: chief.id,
    channelId: chief.dmChannelId,
    text: WELCOME,
    postId: null,
    from: "system",
    fromAgentId: null,
    tainted: false,
    hops: 0,
    // One welcome per Home, even if boot and a provider save race.
    eventId: `welcome-${chief.dmChannelId}`,
  });
  return true;
};

/** A new member of a workspace (runs as them). */
export const onboard = async () => {
  await seed();
  void maybeWelcome().catch((err) => console.warn("welcome skipped:", (err as Error).message));
};
