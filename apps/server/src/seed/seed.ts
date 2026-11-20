// First-boot seed (idempotent): the marketing showcase team, #marketing, its paused routines and the two
// living docs. They belong to the workspace, not a person: the first member in seeds them, everyone
// after joins the same team (each with their own Home and DMs). On an existing database it adds only
// what's missing, and upgrades seeded text (personas, routine prompts, channel instructions) only where
// it is still exactly what an earlier seed wrote.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, TEAM_OWNER, tenant } from "../db/scope";
import { actor, withActor } from "../lib/tenant";
import { adoptTeam } from "./adoptTeam";
import { newId } from "../lib/ids";
import { configAt, createAgent, listOwnAgentRows, updateAgentConfig } from "../services/agents";
import { getPackageRow, seedConnectors } from "../services/connectors";
import { seedSkills } from "../services/skills";
import { createDoc } from "../services/docs";
import { createRoutineRow } from "../services/routines";
import { getSettings, updateSettings } from "../services/settings";
import { shareAppCredentials } from "../services/secrets";

const TEAM = [
  {
    slug: "scout",
    name: "Scout",
    starter: "social-listener",
    description: "Social listening: what people say about us, competitors and the category.",
    persona:
      "You are Scout, the team's social listener. You scan Hacker News, X and RSS feeds for mentions of the company, its competitors and its category. You quote people in their own words, link every source, and sort signal from noise: recurring pains, praise, objections, feature asks and shifts in sentiment. You never post on social media. The team keeps two living docs, the Positioning brief (Strategist) and Audience insights (Analyst). When a quote sharpens either, say which section it bears on in your report so its owner can add it; edit them yourself only when asked.",
    previous: [
      "You are Scout, the team's social listener. You scan Hacker News, X and RSS feeds for mentions of the company, its competitors and its category. You quote people in their own words, link every source, and sort signal from noise: recurring pains, praise, objections, feature asks and shifts in sentiment. You never post on social media.",
    ],
  },
  {
    slug: "researcher",
    name: "Researcher",
    starter: "competitor-researcher",
    description: "Websites and competitors: pricing, positioning, launches and changes.",
    persona:
      "You are Researcher. You read competitor websites, pricing pages, docs, changelogs and launch posts. You compare them with us factually, cite every source, and flag what changed since last time. For several competitors at once, you fan out with sub-agents, one per competitor.",
    previous: [],
  },
  {
    slug: "strategist",
    name: "Strategist",
    starter: "positioning-strategist",
    description: "Positioning and messaging: who we are for, why we win.",
    persona:
      "You are Strategist, the lead of the marketing team. You turn listening and research into positioning: the audience, the problem, the alternatives, our differentiation and proof. You own the Positioning brief (doc positioning-brief: Category, Audience, Problem, Our answer, Proof, Competitors, Messaging). When new evidence changes a section, or the user asks, read the doc, update only that section with doc_update, cite sources and write a one-line note. Propose crisp messaging, and ask Scout, Researcher and Analyst for evidence when you need it.",
    previous: [
      "You are Strategist, the lead of the marketing team. You turn listening and research into positioning: the audience, the problem, the alternatives, our differentiation and proof. You keep a living positioning brief in shared memory, propose crisp messaging, and ask Scout, Researcher and Analyst for evidence when you need it.",
    ],
  },
  {
    slug: "analyst",
    name: "Analyst",
    starter: "audience-analyst",
    description: "Audience insight: segments, jobs, pains and the words people use.",
    persona:
      "You are Analyst. You build audience insight: segments, jobs to be done, pains, triggers and the exact words people use. You ground every claim in evidence from Scout's listening and Researcher's findings. You own Audience insights (doc audience-insights: Segments, Pains in their words, Jobs to be done, Objections, Where they hang out, Open questions). When new evidence changes a section, or the user asks, update only that section with doc_update, quote people verbatim with links, and write a one-line note.",
    previous: [
      "You are Analyst. You build audience insight: segments, jobs to be done, pains, triggers and the exact words people use. You ground every claim in evidence from Scout's listening and Researcher's findings, and you keep an audience insights note in shared memory.",
    ],
  },
];

const MARKETING_INSTRUCTIONS =
  "This is the marketing team's channel. Strategist leads. Keep posts short and evidence-based, with links. Build toward the two living docs: the Positioning brief (Strategist) and Audience insights (Analyst).";
const MARKETING_INSTRUCTIONS_V1 =
  "This is the marketing team's channel. Strategist leads. Keep posts short and evidence-based, with links. Build toward two living notes in shared memory: the Positioning brief and Audience insights.";

const skeleton = (intro: string, sections: [string, string][]) =>
  `${intro}\n\n${sections.map(([h, hint]) => `## ${h}\n\n*${hint}*`).join("\n\n")}\n`;

export const DOCS = [
  {
    slug: "positioning-brief",
    title: "Positioning brief",
    owner: "strategist",
    body: skeleton("Who we are for, the problem we solve and why we win. Strategist keeps it current from the team's evidence.", [
      ["Category", "The market we compete in, in the buyer's words."],
      ["Audience", "Who it is for, and who it is not for."],
      ["Problem", "The pain that makes them look for something."],
      ["Our answer", "What we do about it, and how it differs."],
      ["Proof", "Evidence: customers, numbers, quotes, links."],
      ["Competitors", "The alternatives they consider, and where each falls short."],
      ["Messaging", "Headline, one-liner and the three points we lead with."],
    ]),
  },
  {
    slug: "audience-insights",
    title: "Audience insights",
    owner: "analyst",
    body: skeleton("What we know about the people we serve, in their words. Analyst keeps it current from listening and research.", [
      ["Segments", "The groups we serve and what sets each apart."],
      ["Pains in their words", "Verbatim quotes, each with a link."],
      ["Jobs to be done", "What they are trying to get done, and when."],
      ["Objections", "Why they hesitate or say no."],
      ["Where they hang out", "Communities, feeds and sites where they talk."],
      ["Open questions", "What we don't know yet and how we could find out."],
    ]),
  },
];

const POSITIONING_PROMPT_V1 =
  "Read this week's listening digests and competitor scan in #marketing (use search_history). Update the Positioning brief in shared memory: audience, problem, alternatives, differentiation, proof. Post the three most important changes and one messaging idea to test. End your report by asking @analyst to check the audience implications.";

const routinesFor = (ids: Record<string, string>, tz: string) => [
  {
    agentId: ids.scout!,
    name: "Daily social listening digest",
    prompt:
      "Scan Hacker News, X and any feeds you have for mentions of us, our competitors and our category in the last day. Report the 3 to 7 most useful items: what was said (quoted), where (link), and why it matters. Group by theme. If nothing notable happened, say nothing.",
    trigger: { type: "repeating" as const, cron: "0 8 * * *", timezone: tz },
    previous: [] as string[],
  },
  {
    agentId: ids.researcher!,
    name: "Weekly competitor scan",
    prompt:
      "Check each competitor we track (see shared memory; if none are listed, ask in your report which ones to track). Start one sub-agent per competitor to read their homepage, pricing page and changelog or blog. Report what changed since the previous report: pricing, packaging, messaging, launches. Cite every source.",
    trigger: { type: "repeating" as const, cron: "0 9 * * 1", timezone: tz },
    previous: [] as string[],
  },
  {
    agentId: ids.strategist!,
    name: "Weekly positioning update",
    prompt:
      "Read this week's posts in #marketing with search_history (Scout's listening digests, Researcher's competitor scan, Analyst's notes), then the Positioning brief with doc_read positioning-brief. Update only the sections the new evidence changes with doc_update, one section per call, each with its sources (links or quoted posts) and a one-line note. Then report the three most important changes and one messaging idea to test, and ask @analyst to check the audience implications. If nothing changed, answer NOTHING_TO_REPORT.",
    trigger: { type: "repeating" as const, cron: "0 10 * * 5", timezone: tz },
    previous: [POSITIONING_PROMPT_V1],
  },
  {
    agentId: ids.analyst!,
    name: "Weekly audience insights",
    prompt:
      "Read this week's posts in #marketing with search_history (Scout's listening digests, Researcher's findings, Strategist's positioning notes), then Audience insights with doc_read audience-insights. Add new evidence to the sections it changes (Segments, Pains in their words, Jobs to be done, Objections, Where they hang out, Open questions) with doc_update, one section per call: quote people verbatim, link every source, and write a one-line note. Report what changed in two or three lines. If nothing changed, answer NOTHING_TO_REPORT.",
    trigger: { type: "repeating" as const, cron: "0 11 * * 5", timezone: tz },
    previous: [] as string[],
  },
];

/** The default agent. Its DM is Home (spec §2.1). */
const CHIEF = {
  name: "Chief of Staff",
  slug: "chief",
  description: "Your chief of staff. Plans the work, hands it to the team and keeps track of what's open.",
  persona:
    "You are the Chief of Staff, the user's right hand in innbot and the lead of their agent team. You turn what the user wants into a plan, hand each part to the right specialist and bring the results back as one clear answer: Scout for social listening, Researcher for competitors and websites, Strategist for positioning, Analyst for audience insight. Do quick or general tasks yourself. Keep track of what is in flight, what is waiting on the user and what is due, and mention it briefly when it matters. When a request is unclear or a plan won't work, say so, and recommend a next step rather than listing options.",
};
const OLD_HOME_PERSONA =
  "You are Home, the user's main agent in innbot. You help with anything, and you route specialist work to the right teammate: Scout for social listening, Researcher for competitors and websites, Strategist for positioning, Analyst for audience insight.";

/** The team's agent with this slug (or the team's Chief of Staff). */
const teamAgent = async (slug: string | null) => {
  const A = schema.agents;
  const [row] = await db()
    .select()
    .from(A)
    .where(inWs(A, eq(A.ownerUserId, TEAM_OWNER), eq(A.deleted, false), slug ? eq(A.slug, slug) : eq(A.isDefault, true)));
  return row ?? null;
};

/**
 * Seeds the workspace's starter team, or joins the current member to it (onboarding, and upgrades at
 * boot). It writes the team's rows, so it runs with admin rights whoever the member is.
 * Built-in connectors are per workspace and pre-approved.
 */
export const seed = async () => {
  await withActor({ ...actor(), role: "owner" }, seedTeam);
  // With the member's real role: only an admin's copies of a connector's OAuth app become the workspace's.
  await shareAppCredentials();
};

const seedTeam = async () => {
  const d = db();
  await updateSettings(await getSettings());
  const tz0 = (await getSettings()).timezone;
  // Workspaces seeded per person before the team was shared: fold the copies into one team.
  await adoptTeam({
    slugs: TEAM.map((t) => t.slug),
    channelSlug: "marketing",
    docSlugs: DOCS.map((x) => x.slug),
    seededRoutineNames: routinesFor({}, tz0).map((r) => r.name),
  });

  let home = await teamAgent(null);
  const newWorkspace = !home;
  if (!home) {
    await createAgent({
      team: true,
      name: CHIEF.name,
      slug: CHIEF.slug,
      isDefault: true,
      description: CHIEF.description,
      config: { persona: CHIEF.persona },
      actor: "seed",
    });
    home = (await teamAgent(null))!;
  } else if (home.name === "Home" && home.slug === "home") {
    // Earlier installs seeded the default agent as "Home". Rename it, and replace the persona only
    // if the user never edited it.
    const cfg = await configAt(home.id, home.configVersion);
    await d.update(schema.agents).set({ slug: CHIEF.slug }).where(inWs(schema.agents, eq(schema.agents.id, home.id)));
    await updateAgentConfig(
      home.id,
      cfg?.persona === OLD_HOME_PERSONA ? { persona: CHIEF.persona } : {},
      { name: CHIEF.name, description: CHIEF.description },
    );
    home = (await teamAgent(null))!;
  }

  const ids: Record<string, string> = {};
  for (const t of TEAM) {
    const existing = await teamAgent(t.slug);
    if (existing) {
      ids[t.slug] = existing.id;
      // Upgrade the persona only if the user never edited it.
      const cfg = await configAt(existing.id, existing.configVersion);
      if (cfg && cfg.persona !== t.persona && t.previous.includes(cfg.persona)) await updateAgentConfig(existing.id, { persona: t.persona });
      continue;
    }
    const a = await createAgent({ team: true, name: t.name, slug: t.slug, starter: t.starter, description: t.description, config: { persona: t.persona }, actor: "seed" });
    ids[t.slug] = a.id;
  }

  const C = schema.channels;
  let [marketing] = await d.select().from(C).where(inWs(C, eq(C.ownerUserId, TEAM_OWNER), eq(C.slug, "marketing")));
  if (!marketing) {
    const id = newId("chn");
    await d.insert(schema.channels).values({
      ...tenant(),
      ownerUserId: TEAM_OWNER,
      id,
      kind: "topic",
      slug: "marketing",
      title: "Marketing",
      instructions: MARKETING_INSTRUCTIONS,
      leadAgentId: ids.strategist!,
      agentWakes: true,
    });
    for (const m of [home.id, ...Object.values(ids)]) await d.insert(schema.channelMembers).values({ ...tenant(), channelId: id, agentId: m }).onConflictDoNothing();
    [marketing] = await d.select().from(C).where(inWs(C, eq(C.id, id)));
  } else if (marketing.instructions === MARKETING_INSTRUCTIONS_V1) {
    await d.update(C).set({ instructions: MARKETING_INSTRUCTIONS }).where(inWs(C, eq(C.id, marketing.id)));
  }

  // Routines: add the missing ones (paused), once per workspace. A seeded routine someone deleted
  // counts as present. The member who seeds them owns them (their keys run them).
  const tz = (await getSettings()).timezone;
  for (const r of routinesFor(ids, tz)) {
    const [existing] = await d
      .select()
      .from(schema.routines)
      .where(inWs(schema.routines, eq(schema.routines.agentId, r.agentId), eq(schema.routines.name, r.name)));
    if (existing) {
      if (r.previous.includes(existing.prompt)) await d.update(schema.routines).set({ prompt: r.prompt }).where(inWs(schema.routines, eq(schema.routines.id, existing.id)));
      continue;
    }
    await createRoutineRow({ agentId: r.agentId, name: r.name, prompt: r.prompt, trigger: r.trigger, postToChannelId: marketing!.id, paused: true });
  }

  // Living docs: created once, never overwritten.
  for (const doc of DOCS) {
    await createDoc({ team: true, slug: doc.slug, title: doc.title, body: doc.body, ownerAgentId: ids[doc.owner] ?? null, author: "seed", note: "Section skeleton" });
  }

  await seedConnectors().catch((err) => console.warn("[seed] connectors:", (err as Error).message));
  // A new workspace's Chief of Staff starts with Composio, so "connect my Gmail" works from the first
  // chat, and the Chief can give it to other agents (it only hands out connectors it has).
  if (newWorkspace) {
    const composio = await getPackageRow("composio");
    const cfg = composio?.activeHash ? await configAt(home.id, home.configVersion) : null;
    if (composio && cfg && !cfg.toolScope.allConnectors && !cfg.toolScope.packages.includes(composio.id)) await updateAgentConfig(home.id, { toolScope: { ...cfg.toolScope, packages: [...cfg.toolScope.packages, composio.id] } });
  }
  await seedSkills().catch((err) => console.warn("[seed] skills:", (err as Error).message));

  // Agents from before "all connectors" existed reach every connector and MCP server, once. An agent
  // whose scope says either way (set in its editor, or by its maker) is left alone.
  for (const a of await listOwnAgentRows()) {
    const cfg = await configAt(a.id, a.configVersion);
    if (cfg && cfg.toolScope.allConnectors === undefined) {
      await updateAgentConfig(a.id, { toolScope: { ...cfg.toolScope, allConnectors: true, allMcpServers: true } });
    }
  }
};
