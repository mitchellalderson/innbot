// Seed data for mock mode: the marketing team (PLAN.md "Marketing showcase").
import type {
  Agent,
  Approval,
  Channel,
  ConnectorPackage,
  Doc,
  DocVersion,
  LedgerEntry,
  Memory,
  ModelProvider,
  OutboxItem,
  Post,
  Routine,
  Run,
  SecretMeta,
  SecretRequest,
  Settings,
  Starter,
  SubagentBatch,
  ToolCall,
  Wait,
  WorkCard,
} from "@innbot/shared";
import type { ChannelSuggestion } from "../contract-gaps";
import { cronToWords, nextRuns } from "../lib/cron";
import { seedDocs } from "./docs";

export type DB = {
  settings: Settings;
  modelReady: boolean;
  agents: Agent[];
  status: Record<string, { status: import("@innbot/shared").FleetStatus; unread: boolean }>;
  channels: Channel[];
  posts: Post[];
  workCards: WorkCard[];
  batches: SubagentBatch[];
  approvals: Approval[];
  secretRequests: SecretRequest[];
  outbox: OutboxItem[];
  waits: Wait[];
  runs: Run[];
  routines: Routine[];
  connectors: ConnectorPackage[];
  memory: Memory[];
  docs: Doc[];
  docVersions: DocVersion[];
  ledger: LedgerEntry[];
  secrets: SecretMeta[];
  providers: ModelProvider[];
  starters: Starter[];
  suggestions: ChannelSuggestion[];
  spendUsd: number;
};

const T0 = Date.now();
export const ago = (min: number) => new Date(T0 - min * 60_000).toISOString();
export const ahead = (min: number) => new Date(T0 + min * 60_000).toISOString();

let n = 0;
export const mkId = (p: string) => `${p}_${(++n).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const conv = (channelId: string, agentId: string) => `conv_${channelId}_${agentId}`;

const baseConfig = (over: Partial<Agent["config"]> = {}): Agent["config"] => ({
  persona: "",
  role: null,
  roleLocked: false,
  model: "anthropic:claude-sonnet-5-5",
  fallbacks: ["anthropic:claude-haiku-5-5"],
  subAgentModel: "anthropic:claude-haiku-5-5",
  toolScope: { builtins: ["web_search", "web_read", "memory", "routines", "delegate", "spawn_subagent"], packages: [], mcpServers: [], skills: null },
  memoryMode: "shared",
  autonomyCeiling: null,
  canHandTo: [],
  workingFolder: null,
  codeMode: false,
  ...over,
});

function agent(id: string, name: string, color: string, over: Omit<Partial<Agent>, "config"> & { config?: Partial<Agent["config"]> } = {}): Agent {
  const { config, ...rest } = over;
  return {
    id,
    slug: name.toLowerCase(),
    name,
    description: null,
    avatar: { seed: id, color },
    isDefault: false,
    starter: null,
    archived: false,
    deleted: false,
    config: baseConfig(config),
    configVersion: 3,
    dmChannelId: `ch_dm_${id}`,
    createdAt: ago(60 * 24 * 12),
    updatedAt: ago(60 * 24 * 2),
    ...rest,
  };
}

function channel(over: Partial<Channel> & Pick<Channel, "id" | "kind" | "title">): Channel {
  return {
    slug: null,
    instructions: null,
    agentId: null,
    leadAgentId: null,
    memberAgentIds: [],
    agentWakes: false,
    letAgentsDecide: false, replyMode: "one",
    workingFolder: null,
    archived: false,
    unread: false,
    working: false,
    waitingCount: 0,
    routineCount: 0,
    createdAt: ago(60 * 24 * 12),
    ...over,
  };
}

export function post(over: Partial<Post> & Pick<Post, "channelId" | "kind" | "text">): Post {
  return {
    id: mkId("post"),
    conversationId: null,
    sessionId: "s1",
    authorAgentId: null,
    authorLabel: null,
    mentions: [],
    quotePostId: null,
    runId: null,
    tainted: false,
    needsYou: false,
    urgent: false,
    attachments: [],
    reasoningMs: null,
    createdAt: new Date().toISOString(),
    ...over,
  };
}

export function run(over: Partial<Run> & Pick<Run, "agentId" | "conversationId">): Run {
  return {
    id: mkId("run"),
    configVersion: 3,
    parentRunId: null,
    routineId: null,
    inngestRunId: `01J${Math.random().toString(36).slice(2, 12).toUpperCase()}`,
    status: "completed",
    phase: "idle",
    phaseDetail: null,
    autonomy: "mostly",
    tainted: false,
    depth: 0,
    startedAt: ago(10),
    endedAt: ago(9),
    error: null,
    usage: { inputTokens: 18_400, outputTokens: 1_220, cacheRead: 12_000, usd: 0.07 },
    modelsUsed: [{ model: "anthropic:claude-sonnet-5-5", turn: 1, reason: null }],
    ...over,
  };
}

export function call(over: Partial<ToolCall> & Pick<ToolCall, "runId" | "name" | "summary">): ToolCall {
  return {
    id: mkId("tc"),
    turn: 1,
    effect: "read",
    input: {},
    output: null,
    status: "ok",
    untrusted: false,
    startedAt: ago(10),
    endedAt: ago(10),
    ...over,
  };
}

const fakeHash = (i: number) =>
  Array.from({ length: 64 }, (_, k) => "0123456789abcdef"[(i * 31 + k * 7 + ((i * k) % 13)) % 16]).join("");

// ------------------------------------------------------------------------------------------

export function seed(): DB {
  const home = agent("ag_home", "Chief of Staff", "matcha", {
    slug: "chief",
    isDefault: true,
    description: "Your chief of staff. Plans the work, hands it to the team and keeps track of what's open.",
    config: { role: "I coordinate the marketing team: I take requests, hand research to Scout and Researcher, and keep briefs up to date.", canHandTo: ["ag_scout", "ag_research", "ag_strat", "ag_analyst"] },
  });
  const scout = agent("ag_scout", "Scout", "breeze", {
    starter: "social-listener",
    description: "Social listening on HN, Reddit and X.",
    config: { role: "I watch Hacker News, Reddit and X for mentions of us and our competitors, and summarise what people are saying.", toolScope: { builtins: ["web_search", "web_read", "memory"], packages: ["pkg_hn", "pkg_reddit", "pkg_x"], mcpServers: [], skills: null }, autonomyCeiling: "ask_first" },
  });
  const research = agent("ag_research", "Researcher", "honey", {
    starter: "competitor-researcher",
    description: "Websites, pricing pages and competitor launches.",
    config: { role: "I read competitor websites, changelogs and pricing pages and report what changed.", toolScope: { builtins: ["web_search", "web_read", "memory", "spawn_subagent"], packages: ["pkg_rss"], mcpServers: [], skills: null } },
  });
  const strat = agent("ag_strat", "Strategist", "purplehaze", {
    starter: "positioning-strategist",
    description: "Owns the positioning brief.",
    config: { role: "I turn research into positioning: who we are for, what we replace, and the words we use.", canHandTo: ["ag_scout", "ag_research", "ag_analyst"] },
  });
  const analyst = agent("ag_analyst", "Analyst", "salmon", {
    starter: "audience-analyst",
    description: "Audience and user data.",
    config: { role: null, memoryMode: "private" },
  });
  const agents = [home, scout, research, strat, analyst];

  const chHome = channel({ id: "ch_home", kind: "home", title: "Home", agentId: home.id, leadAgentId: home.id, memberAgentIds: [home.id], waitingCount: 0 });
  home.dmChannelId = chHome.id;
  const dms = agents.slice(1).map((a) =>
    channel({ id: a.dmChannelId, kind: "dm", title: a.name, agentId: a.id, leadAgentId: a.id, memberAgentIds: [a.id] }),
  );
  const chMkt = channel({
    id: "ch_marketing",
    kind: "topic",
    slug: "marketing",
    title: "Marketing",
    instructions: "Keep posts short. Link sources. Strategist owns the brief.",
    leadAgentId: strat.id,
    memberAgentIds: [strat.id, scout.id, research.id, analyst.id],
    agentWakes: true,
    routineCount: 2,
    unread: true,
    workingFolder: "~/innbot/marketing",
  });
  const chComp = channel({
    id: "ch_competitors",
    kind: "topic",
    slug: "competitors",
    title: "Competitors",
    leadAgentId: research.id,
    memberAgentIds: [research.id, scout.id],
    routineCount: 1,
  });
  const chOld = channel({ id: "ch_q3", kind: "topic", slug: "q3-launch", title: "Q3 launch", leadAgentId: strat.id, memberAgentIds: [strat.id], archived: true });
  const channels = [chHome, ...dms, chMkt, chComp, chOld];

  const posts: Post[] = [];
  const workCards: WorkCard[] = [];
  const runs: Run[] = [];
  const batches: SubagentBatch[] = [];
  const approvals: Approval[] = [];
  const outbox: OutboxItem[] = [];
  const waits: Wait[] = [];
  const secretRequests: SecretRequest[] = [];

  // ---------------- Home ----------------
  const hc = conv(chHome.id, home.id);
  posts.push(
    post({ channelId: chHome.id, conversationId: hc, sessionId: "s0", kind: "user", text: "Every weekday morning, pull what people are saying about us on Hacker News and Reddit and post a digest to #marketing.", createdAt: ago(60 * 26) }),
  );
  const r0 = run({ agentId: home.id, conversationId: hc, startedAt: ago(60 * 26), endedAt: ago(60 * 26 - 1) });
  runs.push(r0);
  posts.push(
    post({ channelId: chHome.id, conversationId: hc, sessionId: "s0", kind: "agent", authorAgentId: home.id, runId: r0.id, text: "Done. Scout will run **Daily social listening digest** on weekdays at 8:00 AM and post to #marketing. Quiet days post nothing.", attachments: [{ type: "routine_card", routineId: "rt_digest" }], createdAt: ago(60 * 26 - 1) }),
    post({ channelId: chHome.id, conversationId: hc, sessionId: "s0", kind: "system", text: "Saved to memory: digests go to #marketing", createdAt: ago(60 * 26 - 1) }),
    post({ channelId: chHome.id, conversationId: hc, sessionId: "s1", kind: "session_divider", text: "New session: the conversation got long, so it was summarised\n\nCarried over: daily digest routine set up for Scout (weekdays 8:00 AM → #marketing). Positioning brief lives in Notion › Marketing. You prefer short bullet summaries with links.", createdAt: ago(60 * 3) }),
    post({ channelId: chHome.id, conversationId: hc, kind: "user", text: "Audit docs.inngest.com for broken links and stale screenshots. Summarise what to fix first.", createdAt: ago(60 * 3 - 1) }),
  );
  const r1 = run({ agentId: home.id, conversationId: hc, startedAt: ago(60 * 3 - 1), endedAt: ago(60 * 3 - 4), usage: { inputTokens: 240_000, outputTokens: 4_200, cacheRead: 190_000, usd: 0.61 } });
  runs.push(r1);
  const lastUser = posts[posts.length - 1]!;
  const calls1: ToolCall[] = [];
  for (let i = 0; i < 3; i++) calls1.push(call({ runId: r1.id, name: "web_search", summary: ["site:docs.inngest.com", "inngest docs 404", "inngest docs screenshots"][i]!, startedAt: ago(180), endedAt: ago(180) }));
  for (let i = 0; i < 40; i++)
    calls1.push(call({ runId: r1.id, name: "web_read", summary: `docs.inngest.com/docs/${["functions", "events", "steps", "guides/concurrency", "reference/client", "platform/deployment", "features/inngest-functions", "learn/glossary"][i % 8]}${i > 7 ? `#${i}` : ""}`, untrusted: false, output: '{ "status": 200, "links": 42, "broken": 0 }', startedAt: ago(179), endedAt: ago(179) }));
  calls1.push(call({ runId: r1.id, name: "memory", summary: "save: docs audit findings", effect: "write", startedAt: ago(178), endedAt: ago(178) }));
  calls1.push(call({ runId: r1.id, name: "notion_create_page", summary: "Docs audit — Nov 16", effect: "write", startedAt: ago(178), endedAt: ago(177), output: "Created page 9f2c…" }));
  calls1.push(call({ runId: r1.id, name: "web_read", summary: "docs.inngest.com/docs/legacy/v2", status: "error", output: "HTTP 404 Not Found", startedAt: ago(178), endedAt: ago(178) }));
  workCards.push({ id: mkId("wc"), runId: r1.id, channelId: chHome.id, afterPostId: lastUser.id, calls: calls1, startedAt: ago(180), endedAt: ago(177) });

  // answered approval + repeated approvals
  const apAnswered: Approval = {
    id: mkId("ap"), runId: r1.id, conversationId: hc, channelId: chHome.id, askingAgentId: home.id, askingLabel: "Chief of Staff", tool: "notion_create_page", effect: "write",
    summary: "Create page “Docs audit — Nov 16”", reason: "You asked for a summary; I keep audits in Notion › Marketing.", input: { parent: "Marketing", title: "Docs audit — Nov 16" },
    account: "notion:work", host: "api.notion.com", allowedScopes: ["once", "run", "conversation", "always"], taintNote: null, status: "approved", answeredScope: "once", createdAt: ago(178),
  };
  approvals.push(apAnswered);
  posts.push(post({ channelId: chHome.id, conversationId: hc, kind: "needs_you", text: "", attachments: [{ type: "approval", approvalId: apAnswered.id }], createdAt: ago(178) }));
  for (let i = 0; i < 8; i++) {
    const a: Approval = { ...apAnswered, id: mkId("ap"), tool: "github_create_issue", summary: "inngest/website · fix broken link", effect: "write", reason: "One issue per broken link, as you asked.", input: { repo: "inngest/website", title: `Fix broken link #${i + 1}` }, host: "api.github.com", account: "github:mitch", status: "approved", answeredScope: "once", createdAt: ago(177) };
    approvals.push(a);
    posts.push(post({ channelId: chHome.id, conversationId: hc, kind: "needs_you", text: "", attachments: [{ type: "approval", approvalId: a.id }], createdAt: ago(177) }));
  }

  const longReply = [
    "Here is what to fix first, in order of how many readers it affects.",
    "",
    "**1. Broken links (3)**",
    "- `/docs/legacy/v2` returns 404 and is linked from 14 pages. Redirect it to `/docs/reference/migrating`.",
    "- The concurrency guide links to a removed anchor `#keys-v1`.",
    "- The glossary links to an old blog post that moved.",
    "",
    "**2. Stale screenshots (6)**",
    "- The dashboard screenshots in *Deployment* still show the old sidebar.",
    "- *Local development* shows the Dev Server before the runs timeline change.",
    "- Four more in the *Platform* section; I listed them in the Notion page.",
    "",
    "**3. Copy that no longer matches the product**",
    "- \"Step functions\" is used in three places where the product now says \"steps\".",
    "- The pricing callout mentions a free tier limit that changed in October.",
    "",
    "A redirect for the 404 would look like this:",
    "",
    "```json",
    "{",
    '  "source": "/docs/legacy/v2/:path*",',
    '  "destination": "/docs/reference/migrating",',
    '  "permanent": true',
    "}",
    "```",
    "",
    "I opened 8 GitHub issues, one per broken link and screenshot group, and saved the full list to Notion › Marketing › Docs audit — Nov 16.",
    "",
    "Next, I can draft the new screenshots list for design, or ask Scout whether anyone on HN has complained about the docs recently.",
    "",
    "Notes on method:",
    "- I read 40 pages, starting from the sidebar and following internal links two levels deep.",
    "- External links were checked with a HEAD request only.",
    "- Screenshots were compared against the current UI by date and visible labels, not pixels.",
  ].join("\n");
  const rp = post({ channelId: chHome.id, conversationId: hc, kind: "agent", authorAgentId: home.id, runId: r1.id, text: longReply, reasoningMs: 12_000, createdAt: ago(176) });
  posts.push(rp);
  posts.push(post({ channelId: chHome.id, conversationId: hc, kind: "system", text: "Summarised 40 page reads to keep context short", createdAt: ago(176) }));

  // channel suggestion
  const sug: ChannelSuggestion = {
    id: "sug_docs", slug: "docs-audit", title: "Docs audit", reason: "Docs work keeps coming up in Home. A channel would keep it in one place.",
    movable: [{ id: hc, label: "Docs audit conversation (today)" }, { id: "conv_old_docs", label: "Screenshot list (last week)" }], status: "pending",
  };
  posts.push(post({ channelId: chHome.id, conversationId: hc, kind: "needs_you", authorAgentId: home.id, needsYou: true, text: "Suggest a channel for docs work", attachments: [{ type: "channel_suggestion", suggestionId: sug.id }], createdAt: ago(170) }));

  // outbox + wait in Home
  outbox.push(
    { id: mkId("ob"), approvalId: mkId("ap"), conversationId: hc, channelId: chHome.id, tool: "x_post", summary: "Post thread: “What we learned auditing our own docs” (5 posts)", input: { thread: ["We audited our own docs…", "…"] }, status: "queued", note: null, expiresAt: ahead(60 * 4), createdAt: ago(60) },
    { id: mkId("ob"), approvalId: mkId("ap"), conversationId: hc, channelId: chHome.id, tool: "slack_send", summary: "Send to #docs: audit summary and Notion link", input: { channel: "#docs" }, status: "stale", note: null, expiresAt: ahead(30), createdAt: ago(60 * 2) },
  );
  waits.push({ id: mkId("wt"), agentId: home.id, conversationId: hc, description: "Waiting: reply from @analyst on survey numbers", kind: "tool", expiresAt: ahead(60 * 20), status: "waiting", createdAt: ago(20) });

  // ---------------- Researcher DM: pending approval ----------------
  const rc = conv(research.dmChannelId, research.id);
  posts.push(post({ channelId: research.dmChannelId, conversationId: rc, kind: "user", text: "Check Temporal's and Trigger.dev's pricing pages and update the comparison table in the brief.", createdAt: ago(14) }));
  const r2 = run({ agentId: research.id, conversationId: rc, status: "waiting_approval", phase: "idle", startedAt: ago(13), endedAt: null, tainted: true });
  runs.push(r2);
  const calls2 = [
    call({ runId: r2.id, name: "web_read", summary: "temporal.io/pricing", untrusted: true, output: "Free: 1M actions … Growth: $200/mo …", startedAt: ago(13), endedAt: ago(13) }),
    call({ runId: r2.id, name: "web_read", summary: "trigger.dev/pricing", untrusted: true, output: "Hobby $10 … Pro $50 …", startedAt: ago(12), endedAt: ago(12) }),
    call({ runId: r2.id, name: "notion_update_page", summary: "Positioning brief · comparison table", effect: "write", status: "queued", startedAt: ago(12), endedAt: null }),
  ];
  workCards.push({ id: mkId("wc"), runId: r2.id, channelId: research.dmChannelId, afterPostId: posts[posts.length - 1]!.id, calls: calls2, startedAt: ago(13), endedAt: null });
  const apPending: Approval = {
    id: "ap_pending_research", runId: r2.id, conversationId: rc, channelId: research.dmChannelId, askingAgentId: research.id, askingLabel: "Researcher", tool: "notion_update_page", effect: "write",
    summary: "Update “Positioning brief” › comparison table (2 rows)", reason: "You asked me to update the comparison table with the new prices.",
    input: { page: "Positioning brief", block: "comparison table", rows: [{ vendor: "Temporal", plan: "Growth", price: "$200/mo" }, { vendor: "Trigger.dev", plan: "Pro", price: "$50/mo" }] },
    account: "notion:work", host: "api.notion.com", allowedScopes: ["once"], taintNote: "This run read third-party web pages, so only one-time approval is offered.", status: "pending", answeredScope: null, createdAt: ago(12),
  };
  approvals.push(apPending);
  posts.push(post({ channelId: research.dmChannelId, conversationId: rc, kind: "needs_you", needsYou: true, authorAgentId: research.id, text: "", attachments: [{ type: "approval", approvalId: apPending.id }], createdAt: ago(12) }));
  // Delegation pointer in Researcher's DM
  const bDel: SubagentBatch = {
    id: "batch_del_1", parentRunId: "run_strat_old", kind: "delegate", createdAt: ago(60 * 5),
    children: [{ runId: mkId("run"), conversationId: "conv_del_research_1", label: "competitor-launches", agentId: research.id, status: "done", question: "What did competitors ship this week?", report: "Temporal shipped Nexus GA; Trigger.dev launched v4 with realtime." }],
  };
  batches.push(bDel);
  posts.splice(posts.length - 2, 0, post({ channelId: research.dmChannelId, conversationId: rc, kind: "system", authorAgentId: strat.id, text: "Strategist handed you work", attachments: [{ type: "delegation_pointer", batchId: bDel.id }], createdAt: ago(60 * 5) }));

  // ---------------- Scout DM: unread, working run ----------------
  const sc = conv(scout.dmChannelId, scout.id);
  posts.push(post({ channelId: scout.dmChannelId, conversationId: sc, kind: "agent", authorAgentId: scout.id, tainted: true, text: "Morning digest is up in #marketing. Two threads worth a reply: the HN “durable execution is overrated” thread and r/devops asking for Temporal alternatives.", createdAt: ago(40) }));
  const rScout = run({ id: "run_scout_live", agentId: scout.id, conversationId: sc, status: "running", phase: "tool", phaseDetail: "Running reddit_search", startedAt: ago(1), endedAt: null, tainted: true, routineId: "rt_digest" });
  runs.push(rScout);

  // ---------------- Strategist DM ----------------
  const stc = conv(strat.dmChannelId, strat.id);
  posts.push(post({ channelId: strat.dmChannelId, conversationId: stc, kind: "user", text: "Draft three one-line positioning statements for the AI agents launch.", createdAt: ago(50) }));
  posts.push(post({ channelId: strat.dmChannelId, conversationId: stc, kind: "agent", authorAgentId: strat.id, reasoningMs: 7_000, text: "1. **Agents that finish the job**: durable steps, retries and waits, so a run survives anything.\n2. **The control plane for AI work**: every call, approval and dollar in one place.\n3. **Ship agents like functions**: same SDK, same dashboard, no new infra.\n\nI'd lead with 1 for developers and 2 for platform buyers.", createdAt: ago(48) }));

  // ---------------- #marketing ----------------
  const mk = chMkt.id;
  const rDigest = run({ agentId: scout.id, conversationId: "conv_rt_digest", routineId: "rt_digest", tainted: true, startedAt: ago(60 * 9), endedAt: ago(60 * 9 - 2) });
  runs.push(rDigest);
  workCards.push({ id: mkId("wc"), runId: rDigest.id, channelId: mk, afterPostId: null, startedAt: ago(540), endedAt: ago(538), calls: [
    call({ runId: rDigest.id, name: "hn_search", summary: "query=inngest", untrusted: true, output: "12 hits", startedAt: ago(540), endedAt: ago(540) }),
    call({ runId: rDigest.id, name: "reddit_search", summary: "r/devops durable execution", untrusted: true, output: "8 posts", startedAt: ago(539), endedAt: ago(539) }),
    call({ runId: rDigest.id, name: "web_read", summary: "news.ycombinator.com/item?id=4211…", untrusted: true, startedAt: ago(539), endedAt: ago(538) }),
  ] });
  posts.push(
    post({ channelId: mk, kind: "system", text: "Analyst joined", createdAt: ago(60 * 24) }),
    post({ channelId: mk, kind: "routine", authorAgentId: scout.id, runId: rDigest.id, tainted: true, text: "**Daily social listening digest** · 14 mentions, mostly positive\n\n- HN: “durable execution is overrated” (212 points). Top comment cites us as the counter-example.\n- r/devops: someone asks for Temporal alternatives; two replies recommend us.\n- X: three posts about the agents preview, one confused about pricing.", attachments: [{ type: "routine_card", routineId: "rt_digest" }], createdAt: ago(60 * 9) }),
    post({ channelId: mk, kind: "user", text: "@strategist what should we change in the brief based on this week?", mentions: [strat.id], createdAt: ago(60 * 5) }),
    post({ channelId: mk, kind: "system", text: "Sent to @strategist", createdAt: ago(60 * 5) }),
  );
  const docSeed = seedDocs({ strategist: strat.id, analyst: analyst.id });
  const rStrat = run({ id: "run_strat_old", agentId: strat.id, conversationId: conv(mk, strat.id), startedAt: ago(300), endedAt: ago(290) });
  runs.push(rStrat);
  const bFan: SubagentBatch = {
    id: "batch_fan_1", parentRunId: rStrat.id, kind: "delegate", createdAt: ago(299),
    children: [
      { runId: mkId("run"), conversationId: "conv_del_research_1", label: "competitor-launches", agentId: research.id, status: "done", question: "What did competitors ship this week?", report: "Temporal shipped Nexus GA; Trigger.dev launched v4 with realtime." },
      { runId: mkId("run"), conversationId: "conv_del_scout_1", label: "sentiment", agentId: scout.id, status: "done", question: "How do people describe us vs. Temporal?", report: "“Simpler”, “less infra”. Pricing confusion on X." },
      { runId: mkId("run"), conversationId: "conv_del_analyst_1", label: "signups", agentId: analyst.id, status: "failed", question: "Which signup sources grew this week?", report: null },
    ],
  };
  batches.push(bFan);
  posts.push(
    post({ channelId: mk, kind: "agent", authorAgentId: strat.id, runId: rStrat.id, text: "I asked three agents.", attachments: [{ type: "fanout", batchId: bFan.id }], createdAt: ago(299) }),
    post({ channelId: mk, kind: "system", text: "Blocked a wake: Analyst already woke Strategist 3 times this hour", createdAt: ago(296) }),
    post({ channelId: mk, kind: "agent", authorAgentId: strat.id, runId: rStrat.id, tainted: true, reasoningMs: 9_000, text: "Two changes to the brief:\n\n1. Lead with **“less infra than Temporal”**. It is how people already describe us.\n2. Add a pricing FAQ. Most negative mentions are confusion, not cost.\n\nAnalyst's signup numbers failed to load; I'll retry tomorrow.", createdAt: ago(290) }),
    post({ channelId: mk, kind: "system", runId: rStrat.id, tainted: true, text: "Strategist updated Positioning brief · Messaging", attachments: [{ type: "doc_card", ...docSeed.briefCard }], createdAt: ago(289) }),
  );

  // ---------------- #competitors ----------------
  posts.push(post({ channelId: chComp.id, kind: "agent", authorAgentId: research.id, tainted: true, text: "Weekly competitor scan failed: trigger.dev/changelog timed out twice. I'll retry Monday.", createdAt: ago(60 * 30) }));

  // ---------------- Routines ----------------
  const routines: Routine[] = [
    routine("rt_digest", scout.id, "Daily social listening digest", "Search HN, Reddit and X for mentions of Inngest and competitors. Post a short digest with links. Post nothing on quiet days.", "0 8 * * 1-5", mk, { lastRun: { at: ago(60 * 9), status: "ok", postId: null } }),
    routine("rt_comp", research.id, "Weekly competitor scan", "Read competitor changelogs and pricing pages. Report what changed since last week, one line each.", "0 9 * * 1", chComp.id, { lastRun: { at: ago(60 * 30), status: "failed", postId: null }, initiative: "notify" }),
    routine("rt_pos", strat.id, "Weekly positioning update", "Read this week's digests and scans. Propose changes to the positioning brief. Ask @analyst for signup trends.", "0 16 * * 5", mk, { paused: true, pausedReason: "budget", resumesAt: ahead(60 * 40), caps: { runsPerDay: 2, usdPerDay: 1.5, tokensPerRun: null } }),
    { ...routine("rt_once", home.id, "Launch-day recap", "Collect launch-day mentions and post a recap.", "", chHome.id, { lastRun: null }), trigger: { type: "once", at: ahead(60 * 50), timezone: "America/New_York" }, scheduleText: "Once on Wed at 6:00 PM", nextRunAt: ahead(60 * 50) },
    routine("rt_quiet", analyst.id, "Signup trend check", "Look for unusual changes in signup sources. Stay quiet unless something moved more than 20%.", "0 7 * * *", analyst.dmChannelId, { lastRun: { at: ago(60 * 10), status: "quiet", postId: null }, initiative: "silent" }),
  ];

  // ---------------- Connectors ----------------
  const connectors: ConnectorPackage[] = [hnConnector(), redditConnector(), rssConnector(), xConnector()];

  // ---------------- Memory ----------------
  const memory: Memory[] = [
    { id: mkId("mem"), scope: "user_profile", agentId: null, text: "Prefers short bullet summaries with links.", unverified: false, createdAt: ago(60 * 24 * 5), updatedAt: ago(60 * 24 * 5) },
    { id: mkId("mem"), scope: "shared", agentId: null, text: "Digests go to #marketing.", unverified: false, createdAt: ago(60 * 26), updatedAt: ago(60 * 26) },
    { id: mkId("mem"), scope: "shared", agentId: null, text: "Positioning brief lives in Notion › Marketing.", unverified: false, createdAt: ago(60 * 24 * 3), updatedAt: ago(60 * 24 * 3) },
    { id: mkId("mem"), scope: "agent_private", agentId: scout.id, text: "r/devops mods remove vendor replies; never suggest posting there.", unverified: false, createdAt: ago(60 * 24 * 2), updatedAt: ago(60 * 24 * 2) },
    { id: mkId("mem"), scope: "agent_private", agentId: scout.id, text: "Competitor X account is @temporalio (from a web page).", unverified: true, createdAt: ago(60 * 8), updatedAt: ago(60 * 8) },
    { id: mkId("mem"), scope: "agent_profile", agentId: research.id, text: "Competitors tracked: Temporal, Trigger.dev, Restate, Hatchet.", unverified: false, createdAt: ago(60 * 24 * 4), updatedAt: ago(60 * 24 * 4) },
    { id: mkId("mem"), scope: "agent_private", agentId: home.id, text: "Docs audit findings saved 16 Nov.", unverified: false, createdAt: ago(178), updatedAt: ago(178) },
  ];

  // ---------------- Ledger ----------------
  const ledgerRows: [LedgerEntry["kind"], string, string][] = [
    ["agent", "Created agent Scout", "user"],
    ["activation", "Activated connector hacker-news (2 tools, 1 host)", "user"],
    ["activation", "Activated connector reddit (2 tools, 1 host)", "user"],
    ["grant", "Granted Scout: hacker-news, reddit", "user"],
    ["routine", "Created routine Daily social listening digest", "chief"],
    ["secret", "Saved secret NOTION_TOKEN", "user"],
    ["approval", "Allowed once: notion_create_page · Docs audit — Nov 16", "user"],
    ["effect", "notion_create_page ran · api.notion.com", "chief"],
    ...Array.from({ length: 8 }, (_, i): [LedgerEntry["kind"], string, string] => ["effect", `github_create_issue ran · inngest/website #${812 + i}`, "home"]),
    ["memory_write", "Saved shared memory: Digests go to #marketing", "chief"],
    ["connection", "Connected Notion (workspace: Inngest)", "user"],
    ["approval", "Denied: x_post · reply to HN thread", "user"],
  ];
  const ledger: LedgerEntry[] = ledgerRows.map(([kind, summary, actor], i) => ({
    id: mkId("led"), seq: i + 1, kind, summary, actor, ref: kind === "routine" ? { type: "routine", id: "rt_digest" } : kind === "activation" ? { type: "connector", id: i === 1 ? "pkg_hn" : "pkg_reddit" } : null,
    data: {}, prevHash: i === 0 ? "0".repeat(64) : fakeHash(i - 1), hash: fakeHash(i), createdAt: ago(60 * 24 * 6 - i * 300),
  })).reverse();

  const starters: Starter[] = [
    { id: "social-listener", name: "Social listener", category: "Marketing", description: "Watches HN, Reddit and X for mentions.", autonomyCeiling: "ask_first" },
    { id: "competitor-researcher", name: "Competitor researcher", category: "Marketing", description: "Tracks competitor sites, pricing and launches.", autonomyCeiling: "mostly" },
    { id: "positioning-strategist", name: "Positioning strategist", category: "Marketing", description: "Turns research into positioning and messaging.", autonomyCeiling: "mostly" },
    { id: "audience-analyst", name: "Audience analyst", category: "Marketing", description: "Finds patterns in signups and survey data.", autonomyCeiling: "ask_first" },
    { id: "content-writer", name: "Content writer", category: "Marketing", description: "Drafts posts, threads and launch copy.", autonomyCeiling: "ask_first" },
    { id: "seo-auditor", name: "SEO auditor", category: "Marketing", description: "Checks pages for broken links and metadata.", autonomyCeiling: "mostly" },
    { id: "web-researcher", name: "Web researcher", category: "Research", description: "Answers questions with sources.", autonomyCeiling: "mostly" },
    { id: "paper-reader", name: "Paper reader", category: "Research", description: "Summarises papers and long reports.", autonomyCeiling: "read_only" },
    { id: "code-reviewer", name: "Code reviewer", category: "Engineering", description: "Reviews diffs for bugs and style.", autonomyCeiling: "code" },
    { id: "on-call", name: "On-call helper", category: "Engineering", description: "Reads alerts and logs, suggests fixes.", autonomyCeiling: "ask_first" },
    { id: "inbox-triage", name: "Inbox triage", category: "Operations", description: "Sorts and drafts replies to email.", autonomyCeiling: "ask_first" },
    { id: "meeting-notes", name: "Meeting notes", category: "Operations", description: "Turns transcripts into decisions and tasks.", autonomyCeiling: "mostly" },
    { id: "daily-planner", name: "Daily planner", category: "Personal", description: "Plans your day from calendar and tasks.", autonomyCeiling: "ask_first" },
  ];

  return {
    settings: { globalAutonomy: "mostly", initiativeDial: 0, vacation: false, quietHours: { start: "22:00", end: "07:00" }, timezone: "America/New_York", showReasoning: true, thinking: "high", dailySpendCapUsd: 10, defaultModel: "anthropic:claude-sonnet-5-5", fastModel: "anthropic:claude-haiku-5-5", decisionModel: "openrouter:liquid/d1.2-ultra" },
    modelReady: !new URLSearchParams(location.search).has("nomodel"),
    agents,
    status: {
      ag_home: { status: "idle", unread: false },
      ag_scout: { status: "working", unread: true },
      ag_research: { status: "needs_you", unread: false },
      ag_strat: { status: "done_recently", unread: false },
      ag_analyst: { status: "idle", unread: false },
    },
    channels,
    posts,
    workCards,
    batches,
    approvals,
    secretRequests,
    outbox,
    waits,
    runs,
    routines,
    connectors,
    memory,
    docs: docSeed.docs,
    docVersions: docSeed.versions,
    ledger,
    secrets: [
      { name: "NOTION_TOKEN", createdAt: ago(60 * 24 * 5), updatedAt: ago(60 * 24 * 5) },
      { name: "GITHUB_TOKEN", createdAt: ago(60 * 24 * 9), updatedAt: ago(60 * 24 * 1) },
    ],
    providers: [
      { id: "prov_anthropic", kind: "anthropic", label: "Anthropic", baseUrl: null, keySet: true, models: [
        { id: "anthropic:claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: 500_000 },
        { id: "anthropic:claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 500_000 },
        { id: "anthropic:claude-haiku-5-5", label: "Claude Haiku 5.5", contextWindow: 200_000 },
        { id: "anthropic:claude-fable-5-2", label: "Claude Fable 5.2", contextWindow: 1_000_000 },
      ] },
    ],
    starters,
    suggestions: [sug],
    spendUsd: 2.84,
  };
}

function routine(id: string, agentId: string, name: string, prompt: string, cron: string, channelId: string, over: Partial<Routine> = {}): Routine {
  const next = cron ? nextRuns(cron, 1)[0] : undefined;
  return {
    id, agentId, createdByAgentId: null, name, prompt,
    trigger: { type: "repeating", cron, timezone: "America/New_York" },
    postToChannelId: channelId, alsoSendTo: [], initiative: "digest", quietHours: null, urgent: false, gate: null,
    caps: { runsPerDay: null, usdPerDay: null, tokensPerRun: null }, autonomy: null, paused: false, pausedReason: null, resumesAt: null,
    conversationId: `conv_${id}`, nextRunAt: next ? next.toISOString() : null, lastRun: null, webhook: null,
    scheduleText: cron ? cronToWords(cron) : "", createdAt: ago(60 * 24 * 7),
    ...over,
  };
}

// ---------------- Connector packages ----------------

const JSON_LUA_NOTE = "-- runs inside the innbot Lua harness (innbot.lua provides http, json, log)\n";

function hnConnector(): ConnectorPackage {
  const manifest: ConnectorPackage["manifest"] = {
    name: "hacker-news", title: "Hacker News", description: "Search stories and comments through the Algolia HN API. No account needed.",
    hosts: ["hn.algolia.com/api/v1"], credentials: [], rateLimit: { requests: 30, perSeconds: 60 },
    limits: { timeoutMs: 15_000, memoryMb: 64, maxResponseBytes: 1_000_000 },
    tools: [
      { name: "hn_search", description: "Search stories by keyword.", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: { type: "object", properties: { query: { type: "string" }, days: { type: "integer", default: 7 } }, required: ["query"] } },
      { name: "hn_item", description: "Fetch a story and its top comments.", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
    ],
    watches: [{ name: "new_mentions", description: "New stories matching a query", intervalSeconds: 900 }],
  };
  return {
    id: "pkg_hn", name: manifest.name, title: manifest.title, description: manifest.description, status: "active",
    activeHash: "sha256:7c1e9a0b44d2", draftHash: "sha256:7c1e9a0b44d2", manifest,
    files: {
      "tools/hn_search.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  local since = os.time() - (input.days or 7) * 86400
  local res = http.request({
    method = "GET",
    url = "https://hn.algolia.com/api/v1/search_by_date",
    query = { query = input.query, tags = "story", numericFilters = "created_at_i>" .. since },
  })
  if res.status ~= 200 then
    return { ok = false, error = "HN returned " .. res.status }
  end
  local body = json.decode(res.body)
  local out = {}
  for _, hit in ipairs(body.hits) do
    out[#out + 1] = { id = hit.objectID, title = hit.title, points = hit.points, url = hit.url }
  end
  return { ok = true, stories = out }
end

return M
`,
      "tools/hn_item.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  local res = http.request({ method = "GET", url = "https://hn.algolia.com/api/v1/items/" .. input.id })
  local item = json.decode(res.body)
  local comments = {}
  for i = 1, math.min(10, #item.children) do
    comments[i] = { author = item.children[i].author, text = item.children[i].text }
  end
  return { ok = true, title = item.title, points = item.points, comments = comments }
end

return M
`,
    },
    accounts: [], lastDriver: "wasm", createdByAgentId: null, builtin: true, createdAt: ago(60 * 24 * 6), updatedAt: ago(60 * 24 * 6),
  };
}

function redditConnector(): ConnectorPackage {
  const manifest: ConnectorPackage["manifest"] = {
    name: "reddit", title: "Reddit", description: "Search Reddit through its OAuth API (app-only). The token stays on the server.",
    hosts: ["oauth.reddit.com", "www.reddit.com/api/v1/access_token"], credentials: [{ name: "REDDIT_APP", attach: { type: "oauth", scopes: [], authorizeUrl: "", tokenUrl: "https://www.reddit.com/api/v1/access_token" }, hosts: ["oauth.reddit.com"] }], rateLimit: { requests: 10, perSeconds: 60 },
    limits: { timeoutMs: 20_000, memoryMb: 64, maxResponseBytes: 2_000_000 },
    tools: [
      { name: "reddit_search", description: "Search posts in a subreddit or across Reddit.", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: { type: "object", properties: { query: { type: "string" }, subreddit: { type: "string" } }, required: ["query"] } },
      { name: "reddit_thread", description: "Read a thread with top comments.", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
    ],
    watches: [],
  };
  return {
    id: "pkg_reddit", name: manifest.name, title: manifest.title, description: manifest.description, status: "active",
    activeHash: "sha256:a91f0c3d7720", draftHash: "sha256:a91f0c3d7720", manifest,
    files: {
      "tools/reddit_search.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  local path = input.subreddit and ("/r/" .. input.subreddit .. "/search.json") or "/search.json"
  local res = http.request({
    method = "GET",
    url = "https://www.reddit.com" .. path,
    query = { q = input.query, restrict_sr = input.subreddit and "1" or "0", sort = "new", limit = "25" },
  })
  local data = json.decode(res.body).data
  local posts = {}
  for _, child in ipairs(data.children) do
    local p = child.data
    posts[#posts + 1] = { title = p.title, score = p.score, url = "https://www.reddit.com" .. p.permalink }
  end
  return { ok = true, posts = posts }
end

return M
`,
      "tools/reddit_thread.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  local res = http.request({ method = "GET", url = input.url .. ".json" })
  local data = json.decode(res.body)
  return { ok = true, title = data[1].data.children[1].data.title, comments = #data[2].data.children }
end

return M
`,
    },
    accounts: [], lastDriver: "wasm", createdByAgentId: null, builtin: true, createdAt: ago(60 * 24 * 6), updatedAt: ago(60 * 24 * 6),
  };
}

function rssConnector(): ConnectorPackage {
  const manifest: ConnectorPackage["manifest"] = {
    name: "rss", title: "RSS and Atom", description: "Read feeds from competitor blogs and changelogs.",
    hosts: ["temporal.io/blog", "trigger.dev/changelog", "restate.dev/blog"], credentials: [], rateLimit: { requests: 20, perSeconds: 60 },
    limits: { timeoutMs: 15_000, memoryMb: 64, maxResponseBytes: 1_000_000 },
    tools: [{ name: "feed_read", description: "Read the latest entries from a feed.", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: { type: "object", properties: { url: { type: "string" }, limit: { type: "integer" } }, required: ["url"] } }],
    watches: [{ name: "new_entries", description: "New feed entries", intervalSeconds: 3600 }],
  };
  return {
    id: "pkg_rss", name: manifest.name, title: manifest.title, description: manifest.description, status: "active",
    activeHash: "sha256:3be0d18e9f41", draftHash: "sha256:3be0d18e9f41", manifest,
    files: {
      "tools/feed_read.lua": `${JSON_LUA_NOTE}local M = {}

local function text(s, tag)
  return s:match("<" .. tag .. "[^>]*>(.-)</" .. tag .. ">")
end

function M.run(input)
  local res = http.request({ method = "GET", url = input.url })
  local entries = {}
  for item in res.body:gmatch("<item>(.-)</item>") do
    entries[#entries + 1] = { title = text(item, "title"), link = text(item, "link"), date = text(item, "pubDate") }
    if #entries >= (input.limit or 10) then break end
  end
  return { ok = true, entries = entries }
end

return M
`,
    },
    accounts: [], lastDriver: "inngest-sandbox", createdByAgentId: "ag_research", createdAt: ago(60 * 24 * 4), updatedAt: ago(60 * 24 * 4),
  };
}

function xConnector(): ConnectorPackage {
  const manifest: ConnectorPackage["manifest"] = {
    name: "x", title: "X", description: "Search recent posts and publish replies with a bearer token.",
    hosts: ["api.x.com/2", "upload.x.com"], credentials: [{ name: "X_BEARER_TOKEN", attach: { type: "bearer" } }], rateLimit: { requests: 15, perSeconds: 900 },
    limits: { timeoutMs: 20_000, memoryMb: 64, maxResponseBytes: 1_000_000 },
    tools: [
      { name: "x_search", description: "Search posts from the last 7 days.", effect: "read", untrusted: true, idempotent: true, movesMoney: false, input: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
      { name: "x_post", description: "Publish a post or reply.", effect: "write", untrusted: false, idempotent: false, movesMoney: false, input: { type: "object", properties: { text: { type: "string" }, replyTo: { type: "string" } }, required: ["text"] } },
      { name: "x_delete", description: "Delete one of your posts.", effect: "destructive", untrusted: false, idempotent: true, movesMoney: false, input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
    ],
    watches: [],
  };
  return {
    id: "pkg_x", name: manifest.name, title: manifest.title, description: manifest.description, status: "needs_reapproval",
    activeHash: "sha256:51d0aa9c02e7", draftHash: "sha256:e48b21f7c903", manifest,
    files: {
      "tools/x_search.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  -- The bearer token is attached by the host bridge; it never enters the sandbox.
  local res = http.request({
    method = "GET",
    url = "https://api.x.com/2/tweets/search/recent",
    query = { query = input.query, max_results = "25" },
  })
  return { ok = res.status == 200, posts = json.decode(res.body).data or {} }
end

return M
`,
      "tools/x_post.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  local body = { text = input.text }
  if input.replyTo then body.reply = { in_reply_to_tweet_id = input.replyTo } end
  local res = http.request({ method = "POST", url = "https://api.x.com/2/tweets", json = body })
  return { ok = res.status == 201, id = json.decode(res.body).data.id }
end

return M
`,
      "tools/x_delete.lua": `${JSON_LUA_NOTE}local M = {}

function M.run(input)
  local res = http.request({ method = "DELETE", url = "https://api.x.com/2/tweets/" .. input.id })
  return { ok = res.status == 200 }
end

return M
`,
    },
    accounts: [{ id: "acc_x_1", label: "@inngest", isDefault: true }], lastDriver: "inngest-sandbox", createdByAgentId: "ag_scout", createdAt: ago(60 * 24 * 3), updatedAt: ago(60 * 2),
  };
}
