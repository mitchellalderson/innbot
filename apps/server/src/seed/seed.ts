// First-boot seed (idempotent): the marketing showcase team, #marketing and three paused routines.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { newId } from "../lib/ids";
import { createAgent, defaultAgentRow } from "../services/agents";
import { seedConnectors } from "../services/connectors";
import { createRoutineRow } from "../services/routines";
import { getSettings, updateSettings } from "../services/settings";

const TEAM = [
  {
    slug: "scout",
    name: "Scout",
    starter: "social-listener",
    description: "Social listening: what people say about us, competitors and the category.",
    persona:
      "You are Scout, the team's social listener. You scan Hacker News, Reddit, X and RSS feeds for mentions of the company, its competitors and its category. You quote people in their own words, link every source, and sort signal from noise: recurring pains, praise, objections, feature asks and shifts in sentiment. You never post on social media.",
  },
  {
    slug: "researcher",
    name: "Researcher",
    starter: "competitor-researcher",
    description: "Websites and competitors: pricing, positioning, launches and changes.",
    persona:
      "You are Researcher. You read competitor websites, pricing pages, docs, changelogs and launch posts. You compare them with us factually, cite every source, and flag what changed since last time. For several competitors at once, you fan out with sub-agents, one per competitor.",
  },
  {
    slug: "strategist",
    name: "Strategist",
    starter: "positioning-strategist",
    description: "Positioning and messaging: who we are for, why we win.",
    persona:
      "You are Strategist, the lead of the marketing team. You turn listening and research into positioning: the audience, the problem, the alternatives, our differentiation and proof. You keep a living positioning brief in shared memory, propose crisp messaging, and ask Scout, Researcher and Analyst for evidence when you need it.",
  },
  {
    slug: "analyst",
    name: "Analyst",
    starter: "audience-analyst",
    description: "Audience insight: segments, jobs, pains and the words people use.",
    persona:
      "You are Analyst. You build audience insight: segments, jobs to be done, pains, triggers and the exact words people use. You ground every claim in evidence from Scout's listening and Researcher's findings, and you keep an audience insights note in shared memory.",
  },
];

export const seed = async () => {
  const d = db();
  await updateSettings(await getSettings());

  let home = await defaultAgentRow();
  if (!home) {
    await createAgent({
      name: "Home",
      slug: "home",
      isDefault: true,
      description: "Your main agent. Reaches every other agent.",
      config: {
        persona:
          "You are Home, the user's main agent in innbot. You help with anything, and you route specialist work to the right teammate: Scout for social listening, Researcher for competitors and websites, Strategist for positioning, Analyst for audience insight.",
      },
      actor: "seed",
    });
    home = (await defaultAgentRow())!;
  }

  const ids: Record<string, string> = {};
  for (const t of TEAM) {
    const [existing] = await d.select().from(schema.agents).where(eq(schema.agents.slug, t.slug));
    if (existing) {
      ids[t.slug] = existing.id;
      continue;
    }
    const a = await createAgent({ name: t.name, slug: t.slug, starter: t.starter, description: t.description, config: { persona: t.persona }, actor: "seed" });
    ids[t.slug] = a.id;
  }

  let [marketing] = await d.select().from(schema.channels).where(eq(schema.channels.slug, "marketing"));
  if (!marketing) {
    const id = newId("chn");
    await d.insert(schema.channels).values({
      id,
      kind: "topic",
      slug: "marketing",
      title: "Marketing",
      instructions:
        "This is the marketing team's channel. Strategist leads. Keep posts short and evidence-based, with links. Build toward two living notes in shared memory: the Positioning brief and Audience insights.",
      leadAgentId: ids.strategist!,
      agentWakes: true,
    });
    for (const m of [home.id, ...Object.values(ids)]) await d.insert(schema.channelMembers).values({ channelId: id, agentId: m }).onConflictDoNothing();
    [marketing] = await d.select().from(schema.channels).where(eq(schema.channels.id, id));

    const tz = (await getSettings()).timezone;
    await createRoutineRow({
      agentId: ids.scout!,
      name: "Daily social listening digest",
      prompt:
        "Scan Hacker News, Reddit and any feeds you have for mentions of us, our competitors and our category in the last day. Report the 3 to 7 most useful items: what was said (quoted), where (link), and why it matters. Group by theme. If nothing notable happened, say nothing.",
      trigger: { type: "repeating", cron: "0 8 * * *", timezone: tz },
      postToChannelId: id,
      paused: true,
    });
    await createRoutineRow({
      agentId: ids.researcher!,
      name: "Weekly competitor scan",
      prompt:
        "Check each competitor we track (see shared memory; if none are listed, ask in your report which ones to track). Start one sub-agent per competitor to read their homepage, pricing page and changelog or blog. Report what changed since the previous report: pricing, packaging, messaging, launches. Cite every source.",
      trigger: { type: "repeating", cron: "0 9 * * 1", timezone: tz },
      postToChannelId: id,
      paused: true,
    });
    await createRoutineRow({
      agentId: ids.strategist!,
      name: "Weekly positioning update",
      prompt:
        "Read this week's listening digests and competitor scan in #marketing (use search_history). Update the Positioning brief in shared memory: audience, problem, alternatives, differentiation, proof. Post the three most important changes and one messaging idea to test. End your report by asking @analyst to check the audience implications.",
      trigger: { type: "repeating", cron: "0 10 * * 5", timezone: tz },
      postToChannelId: id,
      paused: true,
    });
  }

  await seedConnectors().catch((err) => console.warn("[seed] connectors:", (err as Error).message));
};
