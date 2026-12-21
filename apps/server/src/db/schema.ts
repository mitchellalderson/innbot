// Drizzle schema for every domain object in @innbot/shared/domain.ts.
// Ids are text (prefixed ULIDs, so they sort by creation). Structured fields are jsonb.
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
  AgentConfig,
  Autonomy,
  ChildRun,
  ConnectorManifest,
  ConnectorTestRun,
  McpAuth,
  McpTestResult,
  MessageEventData,
  PostAttachment,
  Settings,
  Trigger,
} from "@innbot/shared";
import { sql } from "drizzle-orm";
import type { z } from "zod";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
/** Our workspace id (never a Clerk id). Every domain table has it; every query filters on it (db/scope.ts). */
const orgCol = () => text("org_id").notNull();

// ---------- Agents ----------

export const agents = pgTable("agents", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  /** Who owns it. Only the owner sees or configures it (phase 2 adds sharing for use only, §13). */
  ownerUserId: text("owner_user_id").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  /** One line about what the agent does, from its role, for the relevance check when there's no description. */
  roleSummary: text("role_summary"),
  /** sha256 of the role the summary was made from, so a changed role gets a new one. */
  roleSummaryHash: text("role_summary_hash"),
  avatar: jsonb("avatar").$type<{ seed: string; color: string }>().notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  starter: text("starter"),
  archived: boolean("archived").notNull().default(false),
  deleted: boolean("deleted").notNull().default(false),
  configVersion: integer("config_version").notNull().default(1),
  dmChannelId: text("dm_channel_id").notNull(),
  /** Messages the agent has seen while its role was still being inferred (max 3). */
  roleMessages: integer("role_messages").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("agents_org_owner_slug").on(t.orgId, t.ownerUserId, t.slug)]);

/**
 * Who else may use an agent (accounts §3, decided §13): "use" only. Someone it is shared with can talk
 * to it, @mention it and delegate to it, never see its config, persona, tools, connectors or memory.
 * `principalType` "org" shares with every member of the workspace (`principalId` is then the orgId).
 */
export const agentAccess = pgTable(
  "agent_access",
  {
    orgId: orgCol(),
    agentId: text("agent_id").notNull(),
    principalType: text("principal_type").$type<"user" | "org">().notNull(),
    principalId: text("principal_id").notNull(),
    level: text("level").$type<"use">().notNull().default("use"),
    grantedByUserId: text("granted_by_user_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: "agent_access_pk", columns: [t.orgId, t.agentId, t.principalType, t.principalId] })],
);

/** Immutable: one row per config version. Runs freeze the version they started with. */
export const agentConfigVersions = pgTable(
  "agent_config_versions",
  {
  orgId: orgCol(),
    agentId: text("agent_id").notNull(),
    version: integer("version").notNull(),
    config: jsonb("config").$type<AgentConfig>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("acv_agent_version").on(t.agentId, t.version)],
);

// ---------- Channels ----------

export const channels = pgTable("channels", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  kind: text("kind").$type<"home" | "dm" | "topic">().notNull(),
  /** Home and DMs belong to one user; topic channels to their creator until channels hold people (phase 2). */
  ownerUserId: text("owner_user_id").notNull(),
  slug: text("slug"),
  title: text("title").notNull(),
  instructions: text("instructions"),
  agentId: text("agent_id"),
  leadAgentId: text("lead_agent_id"),
  agentWakes: boolean("agent_wakes").notNull().default(false),
  /** The channel's reply mode: true = every relevant agent replies (≤ 3), false = the most relevant one. */
  letAgentsDecide: boolean("let_agents_decide").notNull().default(false),
  /** Optional plain-English reply rule for the relevance check ("Reply to bug reports …"). */
  replyRule: text("reply_rule"),
  workingFolder: text("working_folder"),
  archived: boolean("archived").notNull().default(false),
  createdAt: createdAt(),
}, (t) => [
  // A DM is keyed by (agent, user): someone talking to a shared agent gets their own (accounts §5).
  uniqueIndex("channels_dm_per_user").on(t.orgId, t.ownerUserId, t.agentId).where(sql`kind = 'dm'`),
]);

/** People in a topic channel (accounts §5). The creator is the owner; members are invited by members. */
export const channelPeople = pgTable(
  "channel_people",
  {
    orgId: orgCol(),
    channelId: text("channel_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").$type<"owner" | "member">().notNull().default("member"),
    invitedByUserId: text("invited_by_user_id"),
    joinedAt: createdAt(),
  },
  (t) => [primaryKey({ name: "channel_people_pk", columns: [t.orgId, t.channelId, t.userId] }), index("channel_people_user").on(t.orgId, t.userId)],
);

/** Unread is per user (accounts): the newest post each user has seen in a channel. */
export const channelReads = pgTable(
  "channel_reads",
  {
    orgId: orgCol(),
    userId: text("user_id").notNull(),
    channelId: text("channel_id").notNull(),
    lastReadPostId: text("last_read_post_id"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "channel_reads_pk", columns: [t.orgId, t.userId, t.channelId] })],
);

export const channelMembers = pgTable(
  "channel_members",
  {
  orgId: orgCol(),
    channelId: text("channel_id").notNull(),
    agentId: text("agent_id").notNull(),
    joinedAt: createdAt(),
  },
  (t) => [uniqueIndex("cm_channel_agent").on(t.channelId, t.agentId)],
);

export const channelSuggestions = pgTable("channel_suggestions", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  fromChannelId: text("from_channel_id").notNull(),
  agentId: text("agent_id").notNull(),
  conversationId: text("conversation_id"),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  reason: text("reason").notNull(),
  routineIds: jsonb("routine_ids").$type<string[]>().notNull().default([]),
  status: text("status").$type<"pending" | "accepted" | "declined">().notNull().default("pending"),
  createdAt: createdAt(),
});

// ---------- Conversations, sessions, posts ----------

export const conversations = pgTable(
  "conversations",
  {
  orgId: orgCol(),
    id: text("id").primaryKey(),
    channelId: text("channel_id").notNull(),
    agentId: text("agent_id").notNull(),
    kind: text("kind").$type<"channel" | "routine" | "subagent" | "delegate" | "gateway">().notNull(),
    parentRunId: text("parent_run_id"),
    /** For delegate/sub-agent conversations: the narrowed reach a later message must keep (§1 rule 5). */
    parent: jsonb("parent").$type<MessageEventData["parent"]>(),
    label: text("label"),
    currentSessionId: text("current_session_id"),
    busy: boolean("busy").notNull().default(false),
    activeRunId: text("active_run_id"),
    /** Catch-up digest cursor: the newest post this agent has seen in the channel. */
    lastSeenPostId: text("last_seen_post_id"),
    /** The thread was closed (it was full, or an SDK upgrade dropped it): the next run gets a recap, then this clears. */
    needsRecap: boolean("needs_recap").notNull().default(false),
    /** Context used at the latest model call (input + output tokens) and that model's window. */
    contextTokens: integer("context_tokens"),
    contextLimit: integer("context_limit"),
    createdAt: createdAt(),
  },
  (t) => [index("conv_channel_agent").on(t.channelId, t.agentId, t.kind)],
);

export const sessions = pgTable("sessions", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  reason: text("reason").$type<"start" | "idle" | "new_day" | "new_topic">().notNull(),
  summary: text("summary"),
  createdAt: createdAt(),
});

export const posts = pgTable(
  "posts",
  {
  orgId: orgCol(),
    id: text("id").primaryKey(),
    channelId: text("channel_id").notNull(),
    conversationId: text("conversation_id"),
    sessionId: text("session_id"),
    kind: text("kind").notNull(),
    authorAgentId: text("author_agent_id"),
    /** The person who wrote a user post (channels hold several people). */
    authorUserId: text("author_user_id"),
    authorLabel: text("author_label"),
    text: text("text").notNull(),
    mentions: jsonb("mentions").$type<string[]>().notNull().default([]),
    /** People @mentioned (they are notified; nothing wakes). */
    mentionUserIds: jsonb("mention_user_ids").$type<string[]>().notNull().default([]),
    quotePostId: text("quote_post_id"),
    runId: text("run_id"),
    tainted: boolean("tainted").notNull().default(false),
    needsYou: boolean("needs_you").notNull().default(false),
    urgent: boolean("urgent").notNull().default(false),
    attachments: jsonb("attachments").$type<PostAttachment[]>().notNull().default([]),
    reasoningMs: integer("reasoning_ms"),
    reasoning: text("reasoning"),
    clientId: text("client_id"),
    /** Agent-to-agent hop count of the post (user = 0). */
    hops: integer("hops").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("posts_channel").on(t.channelId, t.id), uniqueIndex("posts_client").on(t.channelId, t.clientId)],
);

// ---------- Runs and work ----------

export type RunUsage = { inputTokens: number; outputTokens: number; cacheRead: number; usd: number };

export const runs = pgTable(
  "runs",
  {
  orgId: orgCol(),
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    channelId: text("channel_id").notNull(),
    agentId: text("agent_id").notNull(),
    configVersion: integer("config_version").notNull(),
    parentRunId: text("parent_run_id"),
    routineId: text("routine_id"),
    /** The human the run acts for: their keys, ceiling, approvals and spend. */
    initiatorUserId: text("initiator_user_id").notNull(),
    inngestRunId: text("inngest_run_id"),
    status: text("status").notNull().default("queued"),
    phase: text("phase").notNull().default("idle"),
    phaseDetail: text("phase_detail"),
    autonomy: text("autonomy").$type<Autonomy>().notNull(),
    tainted: boolean("tainted").notNull().default(false),
    depth: integer("depth").notNull().default(0),
    /** Who started it: user, agent wake, routine, wait, delegate, subagent. */
    origin: text("origin").notNull().default("user"),
    /** For agent wakes: the agent whose post woke it. */
    wokenByAgentId: text("woken_by_agent_id"),
    postsCount: integer("posts_count").notNull().default(0),
    startedAt: ts("started_at").notNull().defaultNow(),
    endedAt: ts("ended_at"),
    error: text("error"),
    usage: jsonb("usage").$type<RunUsage>().notNull().default({ inputTokens: 0, outputTokens: 0, cacheRead: 0, usd: 0 }),
    modelsUsed: jsonb("models_used").$type<{ model: string; turn: number; reason: string | null }[]>().notNull().default([]),
    /** A child run's full report. Its caller sees a capped version and reads the rest with read_report. */
    report: text("report"),
  },
  (t) => [index("runs_conv").on(t.conversationId), index("runs_status").on(t.status)],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
  orgId: orgCol(),
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    workCardId: text("work_card_id").notNull(),
    turn: integer("turn").notNull(),
    name: text("name").notNull(),
    summary: text("summary").notNull(),
    effect: text("effect").$type<"read" | "write" | "destructive">().notNull(),
    input: jsonb("input"),
    output: text("output"),
    status: text("status").notNull(),
    untrusted: boolean("untrusted").notNull().default(false),
    startedAt: ts("started_at").notNull().defaultNow(),
    endedAt: ts("ended_at"),
  },
  (t) => [index("tc_run").on(t.runId)],
);

export const workCards = pgTable("work_cards", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  channelId: text("channel_id").notNull(),
  afterPostId: text("after_post_id"),
  startedAt: ts("started_at").notNull().defaultNow(),
  endedAt: ts("ended_at"),
});

export const subagentBatches = pgTable("subagent_batches", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  parentRunId: text("parent_run_id").notNull(),
  channelId: text("channel_id").notNull(),
  kind: text("kind").$type<"subagent" | "delegate">().notNull(),
  children: jsonb("children").$type<z.infer<typeof ChildRun>[]>().notNull().default([]),
  createdAt: createdAt(),
});

// ---------- Approvals, grants, outbox, secrets ----------

export const approvals = pgTable("approvals", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  initiatorUserId: text("initiator_user_id").notNull(),
  runId: text("run_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  channelId: text("channel_id").notNull(),
  askingAgentId: text("asking_agent_id").notNull(),
  askingLabel: text("asking_label").notNull(),
  tool: text("tool").notNull(),
  effect: text("effect").$type<"read" | "write" | "destructive">().notNull(),
  summary: text("summary").notNull(),
  reason: text("reason").notNull(),
  input: jsonb("input"),
  account: text("account"),
  host: text("host"),
  allowedScopes: jsonb("allowed_scopes").$type<("once" | "run" | "conversation" | "always")[]>().notNull(),
  taintNote: text("taint_note"),
  status: text("status").$type<"pending" | "approved" | "denied" | "queued" | "expired">().notNull().default("pending"),
  answeredScope: text("answered_scope").$type<"once" | "run" | "conversation" | "always">(),
  homePointerPostId: text("home_pointer_post_id"),
  postId: text("post_id"),
  /** What the call acts on, for learning from repeated approvals (lib/approvals approvalTarget). */
  target: text("target"),
  /** The card offers "Always allow this" because the user approved this target once, repeatedly. */
  suggestAlways: boolean("suggest_always").notNull().default(false),
  createdAt: createdAt(),
});

export const grants = pgTable("grants", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  /** Grants are bound to the approver, so they never cover another initiator. */
  grantedByUserId: text("granted_by_user_id").notNull(),
  scope: text("scope").$type<"run" | "conversation" | "always">().notNull(),
  /** run id or conversation id; null for "always". */
  scopeRef: text("scope_ref"),
  agentId: text("agent_id").notNull(),
  tool: text("tool").notNull(),
  account: text("account"),
  host: text("host"),
  inputHash: text("input_hash").notNull(),
  /** Learned grants cover a target (any input), not one input hash. */
  target: text("target"),
  revoked: boolean("revoked").notNull().default(false),
  createdAt: createdAt(),
});

export const outbox = pgTable("outbox", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  initiatorUserId: text("initiator_user_id").notNull(),
  approvalId: text("approval_id").notNull(),
  runId: text("run_id").notNull(),
  agentId: text("agent_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  channelId: text("channel_id").notNull(),
  tool: text("tool").notNull(),
  summary: text("summary").notNull(),
  input: jsonb("input"),
  status: text("status").notNull().default("queued"),
  note: text("note"),
  result: text("result"),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
});

export const secretRequests = pgTable("secret_requests", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  initiatorUserId: text("initiator_user_id").notNull(),
  runId: text("run_id").notNull(),
  channelId: text("channel_id").notNull(),
  agentId: text("agent_id").notNull(),
  name: text("name").notNull(),
  reason: text("reason").notNull(),
  status: text("status").$type<"pending" | "set" | "skipped" | "timed_out">().notNull().default("pending"),
  /** Asks for a new value for one already stored; skipping keeps the old one. */
  replace: boolean("replace").notNull().default(false),
  createdAt: createdAt(),
});

/**
 * Per-user secrets (§13: everyone brings their own keys). AES-256-GCM, bound to its row with AAD
 * (lib/crypto.ts, format v2). Never returned by the API.
 */
export const secrets = pgTable(
  "secrets",
  {
    orgId: orgCol(),
    ownerUserId: text("owner_user_id").notNull(),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "secrets_pk", columns: [t.orgId, t.ownerUserId, t.name] })],
);

// ---------- Routines and waits ----------

export const routines = pgTable("routines", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  /** Runs as this user (§3): their keys, ceiling and spend. */
  ownerUserId: text("owner_user_id").notNull(),
  agentId: text("agent_id").notNull(),
  createdByAgentId: text("created_by_agent_id"),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  trigger: jsonb("trigger").$type<Trigger>().notNull(),
  postToChannelId: text("post_to_channel_id").notNull(),
  alsoSendTo: jsonb("also_send_to").$type<string[]>().notNull().default([]),
  initiative: text("initiative").$type<"silent" | "digest" | "notify" | "interrupt">().notNull().default("digest"),
  quietHours: jsonb("quiet_hours").$type<{ start: string; end: string } | null>(),
  urgent: boolean("urgent").notNull().default(false),
  gate: text("gate"),
  caps: jsonb("caps")
    .$type<{ runsPerDay: number | null; usdPerDay: number | null; tokensPerRun: number | null }>()
    .notNull(),
  autonomy: text("autonomy").$type<Autonomy>(),
  paused: boolean("paused").notNull().default(false),
  pausedReason: text("paused_reason"),
  resumesAt: ts("resumes_at"),
  conversationId: text("conversation_id").notNull(),
  nextRunAt: ts("next_run_at"),
  /** The last slot the scheduler fired (ISO minute). */
  lastSlot: text("last_slot"),
  lastRun: jsonb("last_run").$type<{ at: string; status: "ok" | "quiet" | "failed"; postId: string | null } | null>(),
  lastReport: text("last_report"),
  lastReportTainted: boolean("last_report_tainted").notNull().default(false),
  webhookSecretHash: text("webhook_secret_hash"),
  /** Gate (§4.2): hash of the gate page last time, so an unchanged page skips the run at no cost. */
  gateState: text("gate_state"),
  /** Schedule text worked out when the trigger was saved (events triggers need the connector's words). */
  triggerText: text("trigger_text"),
  /** Self-healing: failed runs in a row, and empty or near-empty reports in a row. */
  failStreak: integer("fail_streak").notNull().default(0),
  emptyStreak: integer("empty_streak").notNull().default(0),
  deleted: boolean("deleted").notNull().default(false),
  createdAt: createdAt(),
});

/**
 * Self-healing (one per routine per 7 days): the host opens a row when a routine keeps failing or
 * comes back empty and wakes its agent to diagnose; the agent fills in a proposed fix; the user
 * applies or dismisses it. Nothing about the routine changes until they apply it.
 */
export const routineFixes = pgTable("routine_fixes", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull(),
  routineId: text("routine_id").notNull(),
  agentId: text("agent_id").notNull(),
  reason: text("reason").$type<"failing" | "empty">().notNull(),
  diagnosis: text("diagnosis").notNull().default(""),
  changes: jsonb("changes").$type<{ prompt?: string; trigger?: Trigger; addConnectors?: string[] }>().notNull().default({}),
  status: text("status").$type<"diagnosing" | "proposed" | "applied" | "dismissed">().notNull().default("diagnosing"),
  postId: text("post_id"),
  createdAt: createdAt(),
  decidedAt: ts("decided_at"),
}, (t) => [index("routine_fixes_routine").on(t.routineId)]);

/** The last daily heartbeat that woke an agent, so the same digest doesn't wake it again for a week. */
export const agentHeartbeats = pgTable("agent_heartbeats", {
  orgId: orgCol(),
  agentId: text("agent_id").primaryKey(),
  day: text("day").notNull(),
  digestHash: text("digest_hash").notNull(),
  wokeAt: ts("woke_at").notNull().defaultNow(),
});

/**
 * One routine's connector watch (§4.2 On events): the cursor the watch returned, the ids already seen,
 * and when to poll next. `key` is the package, watch and params; when the trigger changes it starts over.
 */
export const routineWatches = pgTable("routine_watches", {
  orgId: orgCol(),
  routineId: text("routine_id").primaryKey(),
  key: text("key").notNull(),
  state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
  seen: jsonb("seen").$type<string[]>().notNull().default([]),
  /** False until the first poll has set the baseline. */
  baselined: boolean("baselined").notNull().default(false),
  nextPollAt: ts("next_poll_at").notNull().defaultNow(),
  lastPollAt: ts("last_poll_at"),
  lastEventsAt: ts("last_events_at"),
  lastError: text("last_error"),
  createdAt: createdAt(),
});

/** Deliveries held by quiet hours or batched for a digest. */
export const deliveries = pgTable("deliveries", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  routineId: text("routine_id").notNull(),
  postId: text("post_id").notNull(),
  kind: text("kind").$type<"quiet" | "digest">().notNull(),
  releaseAt: ts("release_at").notNull(),
  released: boolean("released").notNull().default(false),
  createdAt: createdAt(),
});

export const waits = pgTable("waits", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  agentId: text("agent_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  channelId: text("channel_id").notNull(),
  description: text("description").notNull(),
  kind: text("kind").$type<"tool" | "url" | "delay">().notNull(),
  spec: jsonb("spec").notNull(),
  expiresAt: ts("expires_at").notNull(),
  status: text("status").$type<"waiting" | "fired" | "expired" | "cancelled">().notNull().default("waiting"),
  /** "loop": a follow-up the host found in the agent's reply (open loops); "agent": wait_until. */
  origin: text("origin").$type<"agent" | "loop">().notNull().default("agent"),
  /** From a tainted run: the follow-up run starts tainted. */
  tainted: boolean("tainted").notNull().default(false),
  runId: text("run_id"),
  createdAt: createdAt(),
});

// ---------- Connectors ----------

export const connectorPackages = pgTable("connector_packages", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  status: text("status").$type<"draft" | "active" | "needs_reapproval" | "removed">().notNull().default("draft"),
  activeHash: text("active_hash"),
  draftHash: text("draft_hash"),
  lastDriver: text("last_driver").$type<"inngest-sandbox" | "wasm">(),
  storage: jsonb("storage").$type<Record<string, unknown>>().notNull().default({}),
  accounts: jsonb("accounts").$type<{ id: string; label: string; isDefault: boolean }[]>().notNull().default([]),
  createdByAgentId: text("created_by_agent_id"),
  /** Ships with innbot: installed active (pre-approved) and upgraded in place unless the user edits it. */
  builtin: boolean("builtin").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("cp_org_name").on(t.orgId, t.name)]);

/** Content-addressed: one row per hash. */
export const connectorVersions = pgTable(
  "connector_versions",
  {
  orgId: orgCol(),
    packageId: text("package_id").notNull(),
    hash: text("hash").notNull(),
    manifest: jsonb("manifest").$type<ConnectorManifest>().notNull(),
    files: jsonb("files").$type<Record<string, string>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("cv_pkg_hash").on(t.packageId, t.hash)],
);

/**
 * A connector OAuth sign-in in flight (authorization_code + PKCE). `id` is the random state the
 * provider sends back to the callback; it's single-use and expires after 15 minutes. The callback has
 * no session, so the row carries who started it.
 */
export const connectorOauthStates = pgTable("connector_oauth_states", {
  id: text("id").primaryKey(),
  orgId: orgCol(),
  userId: text("user_id").notNull(),
  role: text("role").$type<"owner" | "admin" | "member">().notNull(),
  packageId: text("package_id").notNull(),
  credential: text("credential").notNull(),
  account: text("account"),
  codeVerifier: text("code_verifier").notNull(),
  createdAt: createdAt(),
  usedAt: ts("used_at"),
});

/** Tests of a connector version, shown on the activation card so the user decides on evidence. */
export const connectorTestRuns = pgTable(
  "connector_test_runs",
  {
    id: text("id").primaryKey(),
    orgId: orgCol(),
    packageId: text("package_id").notNull(),
    hash: text("hash").notNull(),
    tool: text("tool").notNull(),
    input: jsonb("input"),
    ok: boolean("ok").notNull(),
    output: text("output").notNull(),
    logs: jsonb("logs").$type<string[]>().notNull(),
    calls: jsonb("calls").$type<ConnectorTestRun["calls"]>().notNull(),
    driver: text("driver").$type<"inngest-sandbox" | "wasm">().notNull(),
    replayed: boolean("replayed").notNull(),
    durationMs: integer("duration_ms").notNull(),
    by: text("by").notNull(),
    /** False while a sandboxed test is still running; the card shows finished ones. */
    finished: boolean("finished").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("ctr_pkg_hash").on(t.packageId, t.hash)],
);

export const connectorRecordings = pgTable(
  "connector_recordings",
  {
    orgId: orgCol(),
    key: text("key").notNull(),
    packageId: text("package_id").notNull(),
    response: jsonb("response").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: "connector_recordings_pk", columns: [t.orgId, t.key] })],
);

// ---------- Memory, ledger, settings, providers ----------

export const memories = pgTable("memories", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  scope: text("scope").$type<"user_profile" | "agent_profile" | "agent_private" | "shared">().notNull(),
  /** Whose memory it is. The user profile is per user; agent memory follows the agent's owner until sharing (phase 2). */
  userId: text("user_id").notNull(),
  agentId: text("agent_id"),
  text: text("text").notNull(),
  unverified: boolean("unverified").notNull().default(false),
  /** Kept by the user: housekeeping never removes, rewrites or flags it. */
  pinned: boolean("pinned").notNull().default(false),
  /** Weekly tidy-up: set when this memory was merged into another (soft delete, undoable). */
  deletedAt: ts("deleted_at"),
  consolidatedInto: text("consolidated_into"),
  /** Weekly tidy-up: "contradicted" or "outdated", with a short reason. Cleared by an edit or undo. */
  flag: text("flag").$type<"contradicted" | "outdated">(),
  flagNote: text("flag_note"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** What one weekly tidy-up did to one memory group (a person's notes, shared, or one agent's), for undo. */
export type ConsolidationAction =
  | { kind: "merge"; keepId: string; removedIds: string[]; textBefore: string; textAfter: string }
  | { kind: "flag"; id: string; flag: "contradicted" | "outdated"; note: string }
  | { kind: "profile"; id: string; textBefore: string; textAfter: string; removedLines: number };

export const memoryConsolidations = pgTable(
  "memory_consolidations",
  {
    orgId: orgCol(),
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    /** "user_profile" | "shared" | "agent:<id>". */
    groupKey: text("group_key").notNull(),
    /** ISO week, e.g. 2026-W47: one tidy-up per group per week. */
    week: text("week").notNull(),
    merged: integer("merged").notNull().default(0),
    flagged: integer("flagged").notNull().default(0),
    actions: jsonb("actions").$type<ConsolidationAction[]>().notNull().default([]),
    undoneAt: ts("undone_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("memcons_group_week").on(t.orgId, t.userId, t.groupKey, t.week)],
);

/**
 * Append-only. One hash chain per workspace (seq per org). Each row's hash = sha256(prevHash +
 * canonical(entry)). Format 1 rows (before accounts) hash without the user columns; format 2 includes them.
 */
export const ledger = pgTable("ledger", {
  orgId: orgCol(),
  seq: integer("seq").notNull(),
  id: text("id").primaryKey(),
  format: integer("format").notNull().default(2),
  kind: text("kind").notNull(),
  summary: text("summary").notNull(),
  actor: text("actor").notNull(),
  /** Who did it (a human), and on whose behalf. Null on format 1 rows and system entries. */
  actorUserId: text("actor_user_id"),
  initiatorUserId: text("initiator_user_id"),
  agentId: text("agent_id"),
  ref: jsonb("ref").$type<{ type: string; id: string } | null>(),
  data: jsonb("data"),
  prevHash: text("prev_hash").notNull(),
  hash: text("hash").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [uniqueIndex("ledger_org_seq").on(t.orgId, t.seq)]);

/** Before accounts: one row (id 1). Copied into user_settings by migration 0009; kept read-only, to drop later. */
export const legacySettings = pgTable("settings", {
  id: integer("id").primaryKey(),
  value: jsonb("value").$type<Settings>().notNull(),
});

/** Settings per user per workspace (autonomy, quiet hours, spend cap, models). */
export const settings = pgTable(
  "user_settings",
  {
    orgId: orgCol(),
    userId: text("user_id").notNull(),
    value: jsonb("value").$type<Settings>().notNull(),
  },
  (t) => [primaryKey({ name: "user_settings_pk", columns: [t.orgId, t.userId] })],
);

/** Model providers are per user (§13): each person's runs use their own keys. */
export const providers = pgTable("providers", {
  orgId: orgCol(),
  userId: text("user_id").notNull(),
  id: text("id").notNull(),
  kind: text("kind").$type<"anthropic" | "openai" | "openai_compatible" | "openrouter">().notNull(),
  label: text("label").notNull(),
  baseUrl: text("base_url"),
  /** Name of the secret that holds the key. */
  secretName: text("secret_name"),
  models: jsonb("models").$type<{ id: string; label: string; contextWindow: number | null }[]>().notNull().default([]),
  createdAt: createdAt(),
}, (t) => [primaryKey({ name: "providers_pk", columns: [t.orgId, t.userId, t.id] })]);

/** Daily spend per routine/agent, for caps and usage. */
export const spend = pgTable(
  "spend",
  {
  orgId: orgCol(),
    /** Spend is per user (§13). */
    userId: text("user_id").notNull(),
    day: text("day").notNull(),
    key: text("key").notNull(), // "total" | "agent:<id>" | "routine:<id>"
    usd: real("usd").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheRead: integer("cache_read").notNull().default(0),
    runs: integer("runs").notNull().default(0),
  },
  (t) => [uniqueIndex("spend_org_user_day_key").on(t.orgId, t.userId, t.day, t.key)],
);

/** Agent-started runs, for the 6-per-hour wake limit. */
export const wakeLog = pgTable("wake_log", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  channelId: text("channel_id").notNull(),
  agentId: text("agent_id").notNull(),
  postId: text("post_id").notNull(),
  createdAt: createdAt(),
});

// ---------- Workspace context ----------

/**
 * What the organisation does, in the owner's words ("We work at Inngest; this workspace markets
 * Inngest"). One per workspace, read by every agent's prompt; admins change it. Not memory: never tidied.
 */
export const workspaceContext = pgTable("workspace_context", {
  orgId: orgCol().primaryKey(),
  text: text("text").notNull(),
  updatedByUserId: text("updated_by_user_id").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// ---------- Living docs ----------

/** Workspace documents the agents maintain. `body` is markdown split into `## ` sections. */
export const docs = pgTable("docs", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull(),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  ownerAgentId: text("owner_agent_id"),
  version: integer("version").notNull().default(1),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  /** "user" | "seed" | agent slug. */
  updatedBy: text("updated_by").notNull(),
  /** The latest version came from a tainted run. */
  tainted: boolean("tainted").notNull().default(false),
  /** Deleted by the user. Kept as a tombstone so the seed doesn't bring a seeded doc back. */
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("docs_org_owner_slug").on(t.orgId, t.ownerUserId, t.slug)]);

/** One row per save; `body` is the doc after that save, so the previous body is the row before. */
export const docVersions = pgTable(
  "doc_versions",
  {
  orgId: orgCol(),
    id: text("id").primaryKey(),
    docId: text("doc_id").notNull(),
    version: integer("version").notNull(),
    body: text("body").notNull(),
    author: text("author").notNull(),
    authorAgentId: text("author_agent_id"),
    note: text("note").notNull(),
    section: text("section"),
    unverified: boolean("unverified").notNull().default(false),
    runId: text("run_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("dv_doc_version").on(t.docId, t.version)],
);

/** Weekly stale-section check: at most one wake of the doc's owning agent per doc per week. */
export const docReviews = pgTable(
  "doc_reviews",
  {
    orgId: orgCol(),
    id: text("id").primaryKey(),
    docId: text("doc_id").notNull(),
    week: text("week").notNull(),
    stale: jsonb("stale").$type<{ section: string; reason: string }[]>().notNull().default([]),
    /** Whether the cheap model check ran (only when there was newer evidence to compare). */
    checked: boolean("checked").notNull().default(false),
    runId: text("run_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("doc_reviews_doc_week").on(t.orgId, t.docId, t.week)],
);

// ---------- Files (docs/research/file-uploads.md). Metadata only: bytes live in the FileStore. ----------

/** What extraction learned about a file, for file_info: an outline, sheets and their columns. */
export interface FileMeta {
  headings?: string[];
  sheets?: { name: string; rows: number; columns: string[] }[];
  /** CSV: the header row and data rows. */
  columns?: string[];
  rows?: number;
  /** Images: pixel size of the stored original. */
  width?: number;
  height?: number;
  /** Images: store key and type of the model-sized copy (long edge 1568px, 5 MB at most). */
  nativeKey?: string;
  nativeMime?: string;
}

export const files = pgTable(
  "files",
  {
  orgId: orgCol(),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    kind: text("kind").$type<"image" | "pdf" | "document" | "sheet" | "text" | "other">().notNull(),
    status: text("status").$type<"uploading" | "processing" | "ready" | "failed">().notNull(),
    error: text("error"),
    pages: integer("pages"),
    textChars: integer("text_chars"),
    /** Who uploaded it. */
    ownerUserId: text("owner_user_id").notNull(),
    sha256: text("sha256").notNull(),
    /** Store key of the bytes: `orgs/<orgId>/users/<ownerUserId>/<sha256>` (older rows: `users/local/<sha256>`). Deduped per (org, user), never across. */
    blobKey: text("blob_key").notNull(),
    /** Store key of the extracted text, when there is text. */
    textKey: text("text_key"),
    meta: jsonb("meta").$type<FileMeta>().notNull().default({}),
    origin: text("origin").$type<"user" | "agent">().notNull().default("user"),
    trusted: boolean("trusted").notNull().default(false),
    /** Where it was uploaded from (hints; reach is decided by file_uses). */
    channelId: text("channel_id"),
    conversationId: text("conversation_id"),
    deletedAt: ts("deleted_at"),
    /** Its owner left the workspace (§13): kept readable only where it was already shared. */
    archivedAt: ts("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [index("files_owner_sha").on(t.orgId, t.ownerUserId, t.sha256)],
);

/** Where a file was sent: agents reach a file only from a channel or conversation it was sent in. */
export const fileUses = pgTable(
  "file_uses",
  {
  orgId: orgCol(),
    fileId: text("file_id").notNull(),
    channelId: text("channel_id").notNull(),
    postId: text("post_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("file_uses_pk").on(t.fileId, t.channelId), index("file_uses_channel").on(t.channelId)],
);

/** Extracted text in chunks, for file_search (ILIKE). `start` is the chunk's offset in the text. */
export const fileChunks = pgTable(
  "file_chunks",
  {
  orgId: orgCol(),
    fileId: text("file_id").notNull(),
    idx: integer("idx").notNull(),
    start: integer("start").notNull(),
    text: text("text").notNull(),
  },
  (t) => [uniqueIndex("file_chunks_pk").on(t.fileId, t.idx)],
);

// ---------- MCP servers and skills (§3.5, §13) ----------

/** Remote MCP servers, per workspace. Credentials are named per-user secrets or per-user OAuth, never stored here. */
export const mcpServers = pgTable("mcp_servers", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  /** Prefixes its tools: `<name>_<tool>`. */
  name: text("name").notNull(),
  url: text("url").notNull(),
  transport: text("transport").$type<"streamable_http">().notNull().default("streamable_http"),
  auth: jsonb("auth").$type<McpAuth>().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  lastTest: jsonb("last_test").$type<McpTestResult>(),
  createdByUserId: text("created_by_user_id").notNull(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("mcp_org_name").on(t.orgId, t.name)]);

/**
 * The SDK's per-user OAuth store (McpOAuthStore): tokens, registered clients and pending sign-ins.
 * Not tenant data by itself (keys carry the server id); always used inside asSystem(). Values are
 * encrypted; `valueHash` makes compare-and-set atomic without decrypting.
 */
export const mcpOAuthStore = pgTable("mcp_oauth_store", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  valueHash: text("value_hash").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Skills in the SKILL.md format. A draft does nothing until the user publishes it. */
export const skills = pgTable("skills", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  body: text("body").notNull(),
  files: jsonb("files").$type<Record<string, string>>().notNull().default({}),
  status: text("status").$type<"draft" | "published">().notNull().default("draft"),
  source: text("source").$type<"seed" | "user" | "agent" | "offer">().notNull(),
  fromRunId: text("from_run_id"),
  createdByUserId: text("created_by_user_id").notNull(),
  /** Deleted by the user: kept as a tombstone so the seed doesn't bring a seeded skill back. */
  deletedAt: ts("deleted_at"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("skills_org_name").on(t.orgId, t.name)]);

/** The host's one-time "Save this as a skill?" offer: one row per run, so it is never offered twice. */
export const skillOffers = pgTable("skill_offers", {
  orgId: orgCol(),
  runId: text("run_id").notNull(),
  userId: text("user_id").notNull(),
  status: text("status").$type<"offered" | "accepted" | "dismissed">().notNull().default("offered"),
  skillId: text("skill_id"),
  postId: text("post_id"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ name: "skill_offers_pk", columns: [t.orgId, t.runId] })]);

/** "Connect <app>?" offers from offer_connection: at most one per app per conversation. */
export const connectionOffers = pgTable("connection_offers", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  agentId: text("agent_id").notNull(),
  channelId: text("channel_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  runId: text("run_id"),
  app: text("app").notNull(),
  appKey: text("app_key").notNull(),
  reason: text("reason").notNull(),
  route: text("route").$type<"composio" | "build">().notNull(),
  status: text("status").$type<"offered" | "accepted" | "dismissed">().notNull().default("offered"),
  choice: text("choice").$type<"composio" | "mcp" | "build">(),
  postId: text("post_id"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("connection_offers_once").on(t.orgId, t.conversationId, t.appKey)]);
// ---------- Proactive help: routine offers, "New topic?" hints, the away brief ----------

/** When each person was last in the app, and the local day of their last "While you were away" brief. */
export const userPresence = pgTable("user_presence", {
  orgId: orgCol(),
  userId: text("user_id").notNull(),
  lastSeenAt: ts("last_seen_at").notNull(),
  lastBriefDay: text("last_brief_day"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ name: "user_presence_pk", columns: [t.orgId, t.userId] })]);

/**
 * One row per model check the host makes on its own (a claim, so a retry or race never checks twice).
 * `key` is per kind: routine = "conversationId:day", topic_shift = the user's post id. Counting rows
 * per day caps the calls.
 */
export const proactiveChecks = pgTable("proactive_checks", {
  orgId: orgCol(),
  userId: text("user_id").notNull(),
  kind: text("kind").$type<"routine" | "topic_shift">().notNull(),
  key: text("key").notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ name: "proactive_checks_pk", columns: [t.orgId, t.userId, t.kind, t.key] })]);

/**
 * Cards the host offered. `key` is unique per user and kind: a routine offer's pattern (so a
 * dismissed pattern is never offered again), or a topic hint's session (one hint per topic).
 */
export const proactiveOffers = pgTable("proactive_offers", {
  orgId: orgCol(),
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  kind: text("kind").$type<"routine" | "topic_shift">().notNull(),
  key: text("key").notNull(),
  channelId: text("channel_id").notNull(),
  status: text("status").$type<"offered" | "accepted" | "dismissed">().notNull().default("offered"),
  /** routine: { name, prompt, cron, agentId, reason }; topic_shift: { postId }. */
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  /** routine: the routine created on accept. */
  resultId: text("result_id"),
  postId: text("post_id"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("proactive_offers_key").on(t.orgId, t.userId, t.kind, t.key)]);

// ---------- Accounts (docs/research/accounts-and-orgs.md) ----------

/** Our users. `clerkUserId` maps a Clerk user to ours; the implicit local user (`usr_local`) has none until claimed. */
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  clerkUserId: text("clerk_user_id").unique(),
  email: text("email"),
  name: text("name"),
  imageUrl: text("image_url"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Tenants. A Clerk org maps to one workspace; each user also has a personal workspace. */
export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  clerkOrgId: text("clerk_org_id").unique(),
  /** Set for a personal workspace: its one user. */
  personalUserId: text("personal_user_id").unique(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

/** Who belongs to which workspace (a cache of Clerk memberships, refreshed from each token). */
export const memberships = pgTable(
  "memberships",
  {
    workspaceId: text("workspace_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").$type<"owner" | "admin" | "member">().notNull(),
    /** When this member's starter team was seeded (onboarding runs once per member). */
    seededAt: ts("seeded_at"),
    /** Set when they left: their agents and routines were archived (§13). */
    leftAt: ts("left_at"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: "memberships_pk", columns: [t.workspaceId, t.userId] })],
);

// ---------- Training data ----------

/** One message in OpenAI chat format, the shape LoRA trainers read. */
export interface TrainingMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  /** The model's visible reasoning, when the teacher showed it. */
  reasoning?: string;
}
export interface TrainingTool {
  type: "function";
  function: { name: string; description?: string; parameters: unknown };
}

/**
 * Every successful model call, as the prompt the model saw and the reply it gave (TRAINING_CAPTURE=1).
 * The raw material for fine-tuning a smaller model on innbot's own work; see services/training.ts.
 */
export const trainingExamples = pgTable(
  "training_examples",
  {
    orgId: orgCol(),
    id: text("id").primaryKey(),
    /** The person the call acted for. */
    userId: text("user_id").notNull(),
    /** agent_turn: one step of an agent's loop. compaction: a history summary. one_shot: a typed task. */
    kind: text("kind").$type<"agent_turn" | "compaction" | "one_shot">().notNull(),
    /** For one-shots: which task (router, memory sweep, ...). */
    task: text("task"),
    agentId: text("agent_id"),
    conversationId: text("conversation_id"),
    runId: text("run_id"),
    turn: integer("turn"),
    /** The model that answered ("provider:model"). */
    teacher: text("teacher").notNull(),
    /** sha256 of prompt and reply: a retried step records once. */
    hash: text("hash").notNull(),
    messages: jsonb("messages").$type<TrainingMessage[]>().notNull(),
    tools: jsonb("tools").$type<TrainingTool[]>().notNull().default([]),
    toolChoice: jsonb("tool_choice").$type<unknown>(),
    reply: jsonb("reply").$type<TrainingMessage>().notNull(),
    usage: jsonb("usage").$type<{ input: number; output: number } | null>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("training_examples_hash").on(t.orgId, t.hash), index("training_examples_run").on(t.orgId, t.runId), index("training_examples_created").on(t.orgId, t.createdAt)],
);
