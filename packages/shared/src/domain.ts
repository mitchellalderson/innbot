// Domain model shared by server and web. The server owns all state; the web renders these.
// Spec references (§) point at inngest-rebuild-feature-spec.md.
import { z } from "zod";

export const Id = z.string().min(1);
export type Id = z.infer<typeof Id>;
export const IsoDate = z.string(); // ISO 8601

// ---------- Effects, autonomy, taint (§3.4, §2.7) ----------

export const Effect = z.enum(["read", "write", "destructive"]);
export type Effect = z.infer<typeof Effect>;

/** Lowest to highest. The level in force is the lowest of global, agent ceiling, routine. */
export const Autonomy = z.enum(["read_only", "ask_first", "code", "mostly", "full"]);
export type Autonomy = z.infer<typeof Autonomy>;
export const AUTONOMY_ORDER: Autonomy[] = ["read_only", "ask_first", "code", "mostly", "full"];
export const minAutonomy = (...levels: (Autonomy | null | undefined)[]): Autonomy => {
  const present = levels.filter((l): l is Autonomy => !!l);
  if (present.length === 0) return "mostly";
  return present.reduce((a, b) => (AUTONOMY_ORDER.indexOf(a) <= AUTONOMY_ORDER.indexOf(b) ? a : b));
};

// ---------- Agents (§2.1) ----------

export const MemoryMode = z.enum(["private", "shared"]);

export const ToolScope = z.object({
  /** Built-in tool names enabled. Default: every built-in except shell. */
  builtins: z.array(z.string()),
  /** Connector (tool package) ids the agent may use, when `allConnectors` isn't set. */
  packages: z.array(Id),
  mcpServers: z.array(Id),
  /** Additive: every active connector, including ones added later (then `packages` is ignored). New agents get it. */
  allConnectors: z.boolean().optional(),
  /** Additive: every enabled MCP server, including ones added later (then `mcpServers` is ignored). New agents get it. */
  allMcpServers: z.boolean().optional(),
  /** null = all skills */
  skills: z.array(Id).nullable(),
});
export type ToolScope = z.infer<typeof ToolScope>;

export const AgentConfig = z.object({
  persona: z.string(), // may be empty; system rules are always appended (§2.1)
  role: z.string().nullable(), // self-written role (§2.1)
  roleLocked: z.boolean(),
  model: z.string(), // "provider:model", e.g. "anthropic:claude-sonnet-5-5"
  fallbacks: z.array(z.string()),
  subAgentModel: z.string().nullable(),
  toolScope: ToolScope,
  memoryMode: MemoryMode,
  autonomyCeiling: Autonomy.nullable(), // null = use global setting
  canHandTo: z.array(Id), // agent ids
  workingFolder: z.string().nullable(),
  codeMode: z.boolean(),
  /**
   * Additive. In topic channels, replies when a message is relevant to it without being @mentioned.
   * Missing means on; off means it replies only when @mentioned.
   */
  replyWhenRelevant: z.boolean().optional(),
  /** Additive. A daily host check of its routines, docs, connector keys and follow-ups. Missing means on. */
  heartbeat: z.boolean().optional(),
  /** Additive. Tracks follow-ups it promises in replies ("I'll check back Friday"). Missing means on. */
  openLoops: z.boolean().optional(),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export const Agent = z.object({
  id: Id,
  slug: z.string(), // @slug
  name: z.string(),
  description: z.string().nullable(),
  avatar: z.object({ seed: z.string(), color: z.string() }),
  isDefault: z.boolean(),
  starter: z.string().nullable(),
  archived: z.boolean(),
  deleted: z.boolean(),
  config: AgentConfig,
  configVersion: z.number().int(), // runs freeze the version they started with (rule 3)
  dmChannelId: Id,
  createdAt: IsoDate,
  updatedAt: IsoDate,
  /**
   * Accounts phase 2 (additive). "owner": yours. "use": shared with you; you can talk to it, and its
   * config, persona, tools, connectors and memory are hidden (config comes back blank).
   */
  access: z.enum(["owner", "use"]).optional(),
  /** Who owns it, when it isn't you ("Shared by …"). */
  ownerName: z.string().nullable().optional(),
  /** Additive: the workspace's team owns it. Everyone uses it; admins change it ("owner" access). */
  team: z.boolean().optional(),
});
export type Agent = z.infer<typeof Agent>;

/** Who an agent is shared with, for use only (accounts §13). Owner only. */
export const AgentSharing = z.object({
  workspace: z.boolean(),
  userIds: z.array(Id),
});
export type AgentSharing = z.infer<typeof AgentSharing>;

/** A person in the workspace (accounts phase 2): for sharing, channel invites and @mentions. */
export const Person = z.object({
  id: Id,
  name: z.string(),
  /** @handle, unique in the workspace. */
  handle: z.string(),
  email: z.string().nullable(),
  imageUrl: z.string().nullable(),
  role: z.enum(["owner", "admin", "member"]),
  isYou: z.boolean(),
});
export type Person = z.infer<typeof Person>;

/** Fleet status, first match wins (§9). */
export const FleetStatus = z.enum([
  "offline",
  "needs_you",
  "working",
  "over_budget",
  "archived",
  "done_recently",
  "idle",
]);
export type FleetStatus = z.infer<typeof FleetStatus>;

export const AgentSummary = Agent.pick({
  id: true,
  slug: true,
  name: true,
  avatar: true,
  isDefault: true,
  archived: true,
  dmChannelId: true,
}).extend({
  status: FleetStatus,
  waitingCount: z.number().int(),
  unread: z.boolean(),
  /** Accounts phase 2 (additive): see Agent.access / Agent.ownerName. */
  access: z.enum(["owner", "use"]).optional(),
  ownerName: z.string().nullable().optional(),
  /** Additive: the owner's user id when it isn't you or the team (the People page lists it under them). */
  ownerUserId: Id.nullable().optional(),
  /** Yours, and shared with someone. */
  shared: z.boolean().optional(),
  /** Additive: the workspace's team owns it. */
  team: z.boolean().optional(),
});
export type AgentSummary = z.infer<typeof AgentSummary>;

export const Starter = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  description: z.string(),
  autonomyCeiling: Autonomy,
});
export type Starter = z.infer<typeof Starter>;

// ---------- Channels and posts (§2.2) ----------

export const ChannelKind = z.enum(["home", "dm", "topic"]);
export type ChannelKind = z.infer<typeof ChannelKind>;

export const Channel = z.object({
  id: Id,
  kind: ChannelKind,
  slug: z.string().nullable(), // #slug for topic
  title: z.string(),
  instructions: z.string().nullable(),
  agentId: Id.nullable(), // owner for home/dm
  leadAgentId: Id.nullable(),
  memberAgentIds: z.array(Id),
  /** Accounts phase 2 (additive): the people in a topic channel (the creator first). */
  memberUserIds: z.array(Id).optional(),
  /** Accounts phase 2 (additive): the channel's creator; only they change its settings. */
  ownerUserId: Id.optional(),
  /** Additive: the workspace's team channel. Everyone in the workspace is in it; admins change it. */
  team: z.boolean().optional(),
  /** Additive: the current user may change its settings (its creator, or an admin for a team channel). */
  canEdit: z.boolean().optional(),
  /** Names and avatars of member agents you can't use yourself (another person's), for display. */
  agentDirectory: z
    .array(z.object({ id: Id, slug: z.string(), name: z.string(), avatar: z.object({ seed: z.string(), color: z.string() }), ownerName: z.string().nullable().optional() }))
    .optional(),
  agentWakes: z.boolean(), // agent-to-agent wakes switch (§2.3), default false
  /** Mirrors replyMode: true when every relevant agent replies. Kept for older clients. */
  letAgentsDecide: z.boolean(),
  /**
   * Additive. Who replies to a message that mentions nobody: the most relevant member ("one", ties
   * go to the lead) or each relevant member, at most 3 ("every"). Missing means "one".
   */
  replyMode: z.enum(["one", "every"]).optional(),
  /**
   * Additive. A plain-English rule for when agents reply to a message that mentions nobody, e.g.
   * "Reply to bug reports and anything mentioning a competitor". The relevance check applies it
   * as well as the agents' roles. Null or missing: roles only.
   */
  replyRule: z.string().nullable().optional(),
  workingFolder: z.string().nullable(),
  archived: z.boolean(),
  unread: z.boolean(),
  /** The newest post the user has read here, for "New since you left" (additive). */
  lastReadPostId: z.string().nullable().optional(),
  working: z.boolean(),
  waitingCount: z.number().int(),
  routineCount: z.number().int(),
  /**
   * Context used by the current topic's conversation (the owner's in Home and DMs, the lead's in a
   * topic channel) against that model's own window. Null until a model has answered in this topic.
   */
  context: z.object({ used: z.number().int(), limit: z.number().int(), agentId: Id }).nullable().optional(),
  createdAt: IsoDate,
});
export type Channel = z.infer<typeof Channel>;

export const PostKind = z.enum([
  "user", // the user's message
  "agent", // an agent's answer
  "routine", // a routine result
  "subagent", // a sub-agent post (agent/label)
  "system", // quiet note: joined, sent to, blocked wake, memory saved, summarised...
  "needs_you", // needs-you item (approval, secret request, channel suggestion pointer)
  "session_divider",
  "moved_marker",
]);
export type PostKind = z.infer<typeof PostKind>;

// ---------- Files (docs/research/file-uploads.md) ----------

export const FileKind = z.enum(["image", "pdf", "document", "sheet", "text", "other"]);
export type FileKind = z.infer<typeof FileKind>;

/** An uploaded file. Bytes live in the file store; posts, events and threads carry only this. */
export const FileRef = z.object({
  id: Id,
  name: z.string(),
  mime: z.string(), // sniffed on the server, not trusted from the client
  size: z.number().int(),
  kind: FileKind,
  /** uploading → processing (text extraction) → ready, or failed with `error`. */
  status: z.enum(["uploading", "processing", "ready", "failed"]),
  error: z.string().nullable(),
  pages: z.number().int().nullable(), // PDFs
  textChars: z.number().int().nullable(), // extracted text size, when there is text
  origin: z.enum(["user", "agent"]),
  /** Uploaded files are untrusted (they may hold injected instructions); reading them taints a run. */
  trusted: z.boolean(),
  createdAt: IsoDate,
});
export type FileRef = z.infer<typeof FileRef>;

/** Limits, stated plainly in the UI. */
export const FILE_LIMITS = { maxFileBytes: 25 * 1024 * 1024, maxFilesPerMessage: 10, maxMessageBytes: 50 * 1024 * 1024 } as const;

export const PostAttachment = z.discriminatedUnion("type", [
  z.object({ type: z.literal("approval"), approvalId: Id }),
  z.object({ type: z.literal("secret_request"), secretRequestId: Id }),
  z.object({ type: z.literal("routine_card"), routineId: Id }),
  z.object({ type: z.literal("fanout"), batchId: Id }),
  z.object({ type: z.literal("delegation_pointer"), batchId: Id }),
  z.object({ type: z.literal("channel_suggestion"), suggestionId: Id }),
  z.object({ type: z.literal("connector_card"), packageId: Id, versionHash: z.string() }),
  z.object({ type: z.literal("pointer"), channelId: Id, postId: Id.optional(), label: z.string() }),
  /** A living doc was updated by an agent; opens the doc (additive). */
  z.object({ type: z.literal("doc_card"), docId: Id, slug: z.string(), title: z.string(), section: z.string().nullable(), versionId: Id }),
  /** An agent briefed several agents at once ("Messaged … N agents"); each got it in its own chat (additive). */
  z.object({ type: z.literal("agents_messaged"), agentIds: z.array(Id), wantReply: z.boolean(), woken: z.boolean().optional() }),
  /** An agent's answer that lives in its own DM, shown where it was asked (additive). */
  z.object({ type: z.literal("agent_message"), fromAgentId: Id, channelId: Id, postId: Id, preview: z.string() }),
  /** A file sent with the message (additive). Opens a preview in the right column. */
  z.object({ type: z.literal("file"), fileId: Id, name: z.string(), mime: z.string(), size: z.number().int(), kind: FileKind }),
  /** The host's one-time "Save this as a skill?" offer after a long, clean run (§3.5, additive). */
  z.object({ type: z.literal("skill_offer"), runId: Id }),
  /** A quiet line that opens a page (additive), e.g. "Tidied memory: merged 4, flagged 1" → Memory. */
  z.object({ type: z.literal("page_link"), page: z.enum(["memory"]), label: z.string() }),
  /** An agent's "Connect <app>?" offer when it can't reach a service (additive). Dismissible. */
  z.object({ type: z.literal("connection_offer"), offerId: Id }),
  /** The host's offer to turn repeated requests into a routine (additive). */
  z.object({ type: z.literal("routine_offer"), offerId: Id }),
  /** A quiet "New topic?" hint when a message changes subject in Home or a DM (additive). */
  z.object({ type: z.literal("topic_shift"), offerId: Id }),
  /** An agent's proposed fix for a routine that keeps failing or coming back empty (additive). */
  z.object({ type: z.literal("routine_fix"), fixId: Id }),
  /**
   * A sign-in link a connector returned (`sign_in` in its output, additive): the user opens it to
   * connect an app. The host checks it's https and on the connector's own domain before posting.
   */
  z.object({
    type: z.literal("sign_in_link"),
    url: z.string(),
    label: z.string(), // the app, e.g. "Gmail"
    connector: z.string(), // the connector's title, e.g. "Composio"
    expiresAt: IsoDate.nullable(),
  }),
]);
export type PostAttachment = z.infer<typeof PostAttachment>;

export const Post = z.object({
  id: Id,
  channelId: Id,
  conversationId: Id.nullable(),
  sessionId: Id.nullable(),
  kind: PostKind,
  authorAgentId: Id.nullable(), // null for user/system
  /** Accounts phase 2 (additive): the person who wrote a user post. */
  authorUserId: Id.nullable().optional(),
  /** People @mentioned (notified; nothing wakes). */
  mentionUserIds: z.array(Id).optional(),
  authorLabel: z.string().nullable(), // "agent/label" for sub-agents
  text: z.string(),
  mentions: z.array(Id), // agent ids
  quotePostId: Id.nullable(),
  runId: Id.nullable(), // the work behind it (See work)
  tainted: z.boolean(), // shield (§9)
  needsYou: z.boolean(),
  urgent: z.boolean(),
  attachments: z.array(PostAttachment),
  reasoningMs: z.number().int().nullable(), // "Thought for 12s"
  /** What the model thought before this reply, when it thought. Never shown in topic channels. */
  reasoning: z.string().nullable().optional(),
  createdAt: IsoDate,
});
export type Post = z.infer<typeof Post>;

// ---------- Conversations, runs, work (§1, §5.1, §8.3) ----------

export const Conversation = z.object({
  id: Id, // also the Inngest thread key
  channelId: Id,
  agentId: Id,
  kind: z.enum(["channel", "routine", "subagent", "delegate", "gateway"]),
  parentRunId: Id.nullable(),
  label: z.string().nullable(),
  currentSessionId: Id.nullable(),
  busy: z.boolean(),
  createdAt: IsoDate,
});
export type Conversation = z.infer<typeof Conversation>;

export const RunStatus = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "waiting_children",
  "completed",
  "failed",
  "stopped",
  "interrupted",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunPhase = z.enum(["thinking", "writing", "tool", "waiting_agents", "idle"]);
export type RunPhase = z.infer<typeof RunPhase>;

export const Run = z.object({
  id: Id,
  conversationId: Id,
  agentId: Id,
  configVersion: z.number().int(),
  parentRunId: Id.nullable(),
  routineId: Id.nullable(),
  inngestRunId: z.string().nullable(),
  status: RunStatus,
  phase: RunPhase,
  phaseDetail: z.string().nullable(), // "Running http_fetch", "Waiting on 3 agents · 1 done"
  autonomy: Autonomy,
  tainted: z.boolean(),
  depth: z.number().int(),
  startedAt: IsoDate,
  endedAt: IsoDate.nullable(),
  error: z.string().nullable(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheRead: z.number(),
    usd: z.number(),
  }),
  modelsUsed: z.array(z.object({ model: z.string(), turn: z.number(), reason: z.string().nullable() })),
});
export type Run = z.infer<typeof Run>;

export const ToolCallStatus = z.enum(["running", "ok", "error", "denied", "queued", "interrupted"]);

export const ToolCall = z.object({
  id: Id,
  runId: Id,
  turn: z.number().int(),
  name: z.string(),
  summary: z.string(), // one line for the work card
  effect: Effect,
  input: z.unknown(),
  output: z.string().nullable(), // truncated for display
  status: ToolCallStatus,
  untrusted: z.boolean(),
  startedAt: IsoDate,
  endedAt: IsoDate.nullable(),
});
export type ToolCall = z.infer<typeof ToolCall>;

/** A work card: the tool calls between two messages (§8.3). */
export const WorkCard = z.object({
  id: Id,
  runId: Id,
  channelId: Id,
  afterPostId: Id.nullable(),
  calls: z.array(ToolCall),
  startedAt: IsoDate,
  endedAt: IsoDate.nullable(),
});
export type WorkCard = z.infer<typeof WorkCard>;

// ---------- Sub-agents and delegation (§2.4, §2.5) ----------

export const ChildStatus = z.enum(["queued", "running", "asking", "waiting_approval", "done", "failed", "stopped"]);

export const ChildRun = z.object({
  runId: Id,
  conversationId: Id,
  label: z.string(),
  agentId: Id, // delegate's agent, or the parent's agent for generic sub-agents
  status: ChildStatus,
  question: z.string().nullable(),
  report: z.string().nullable(), // capped at 8,000 chars
});

export const SubagentBatch = z.object({
  id: Id,
  parentRunId: Id,
  kind: z.enum(["subagent", "delegate"]),
  children: z.array(ChildRun),
  createdAt: IsoDate,
});
export type SubagentBatch = z.infer<typeof SubagentBatch>;

// ---------- Approvals, outbox, secrets (§2.6, §10) ----------

export const ApprovalScope = z.enum(["once", "run", "conversation", "always"]);
export type ApprovalScope = z.infer<typeof ApprovalScope>;

export const Approval = z.object({
  id: Id,
  runId: Id,
  conversationId: Id,
  channelId: Id, // where the top-level work is
  askingAgentId: Id,
  askingLabel: z.string(), // "Research" or "Home/scan-reddit"
  tool: z.string(),
  effect: Effect,
  summary: z.string(),
  reason: z.string(), // why it is asking
  input: z.unknown(),
  account: z.string().nullable(),
  host: z.string().nullable(),
  allowedScopes: z.array(ApprovalScope), // tainted runs: ["once"]; destructive: no "always"
  taintNote: z.string().nullable(),
  status: z.enum(["pending", "approved", "denied", "queued", "expired"]),
  answeredScope: ApprovalScope.nullable(),
  /**
   * Additive. The user approved this tool on this target once, three times in 14 days, so the card
   * offers "Always allow this" up front. Never set for destructive, money, tainted or routine runs.
   */
  suggestAlways: z.boolean().optional(),
  createdAt: IsoDate,
});
export type Approval = z.infer<typeof Approval>;

/** A standing "always" grant, listed in settings so it can be revoked (additive). */
export const Grant = z.object({
  id: Id,
  agentId: Id,
  agentName: z.string(),
  tool: z.string(),
  /** What it covers, in words: "slack.post_message", "#marketing", "api.x.com". */
  covers: z.string(),
  account: z.string().nullable(),
  host: z.string().nullable(),
  /** Learned from repeated approvals: covers any input to the target. Otherwise one exact input. */
  learned: z.boolean(),
  createdAt: IsoDate,
});
export type Grant = z.infer<typeof Grant>;

export const OutboxItem = z.object({
  id: Id,
  approvalId: Id,
  conversationId: Id,
  channelId: Id,
  tool: z.string(),
  summary: z.string(),
  input: z.unknown(),
  status: z.enum(["queued", "approved", "rejected", "stale", "expired", "done", "failed"]),
  note: z.string().nullable(),
  expiresAt: IsoDate,
  createdAt: IsoDate,
});
export type OutboxItem = z.infer<typeof OutboxItem>;

export const SecretRequest = z.object({
  id: Id,
  runId: Id,
  channelId: Id,
  agentId: Id,
  name: z.string(),
  reason: z.string(), // the agent's words
  status: z.enum(["pending", "set", "skipped", "timed_out"]),
  /** Additive: asks for a new value for a secret that's already stored (a service rejected it). */
  replace: z.boolean().optional(),
  createdAt: IsoDate,
});
export type SecretRequest = z.infer<typeof SecretRequest>;

/** Write-only: the value never comes back. */
export const SecretMeta = z.object({
  name: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  /** Additive: the workspace's, shared by everyone (a connector's OAuth app). Admins change it. */
  shared: z.boolean().optional(),
});
export type SecretMeta = z.infer<typeof SecretMeta>;

// ---------- Routines and waits (§4) ----------

export const Trigger = z.discriminatedUnion("type", [
  z.object({ type: z.literal("repeating"), cron: z.string(), timezone: z.string() }),
  z.object({ type: z.literal("once"), at: IsoDate, timezone: z.string() }),
  z.object({
    type: z.literal("events"),
    packageId: Id,
    watch: z.string(),
    /** Added: values for the watch's declared params (e.g. { query: "inngest" }). */
    params: z.record(z.string(), z.string()).optional(),
  }),
  z.object({ type: z.literal("webhook") }),
]);
export type Trigger = z.infer<typeof Trigger>;

export const Initiative = z.enum(["silent", "digest", "notify", "interrupt"]);
export type Initiative = z.infer<typeof Initiative>;

export const Routine = z.object({
  id: Id,
  agentId: Id, // owner (who runs it)
  createdByAgentId: Id.nullable(),
  name: z.string(),
  prompt: z.string(),
  trigger: Trigger,
  postToChannelId: Id,
  alsoSendTo: z.array(z.string()),
  initiative: Initiative,
  quietHours: z.object({ start: z.string(), end: z.string() }).nullable(), // null = global
  urgent: z.boolean(),
  gate: z.string().nullable(),
  caps: z.object({
    runsPerDay: z.number().int().nullable(),
    usdPerDay: z.number().nullable(),
    tokensPerRun: z.number().int().nullable(),
  }),
  autonomy: Autonomy.nullable(),
  paused: z.boolean(),
  pausedReason: z.string().nullable(), // "budget"
  resumesAt: IsoDate.nullable(),
  conversationId: Id, // its own private conversation
  nextRunAt: IsoDate.nullable(),
  lastRun: z
    .object({ at: IsoDate, status: z.enum(["ok", "quiet", "failed"]), postId: Id.nullable() })
    .nullable(),
  webhook: z.object({ url: z.string() }).nullable(), // secret is shown once at creation
  scheduleText: z.string(), // "Weekdays at 8:00 AM"
  createdAt: IsoDate,
  /** Additive: false for a team agent's routine someone else owns (it runs on their keys). Missing means yours. */
  canEdit: z.boolean().optional(),
  /** Additive: who owns it, when it isn't you. */
  ownerName: z.string().nullable().optional(),
});
export type Routine = z.infer<typeof Routine>;

export const Wait = z.object({
  id: Id,
  agentId: Id,
  conversationId: Id,
  description: z.string(), // "Waiting: …"
  kind: z.enum(["tool", "url", "delay"]),
  expiresAt: IsoDate,
  status: z.enum(["waiting", "fired", "expired", "cancelled"]),
  createdAt: IsoDate,
  /** Additive. "loop": a follow-up the host found in the agent's reply (open loops). Missing means "agent". */
  origin: z.enum(["agent", "loop"]).optional(),
  /** Additive. It came from a tainted run; the follow-up run is tainted too. */
  tainted: z.boolean().optional(),
});
export type Wait = z.infer<typeof Wait>;

/** Additive. A fix an agent proposed for its routine (self-healing). Nothing changes until the user applies it. */
export const RoutineFix = z.object({
  id: Id,
  routineId: Id,
  routineName: z.string(),
  agentId: Id,
  reason: z.enum(["failing", "empty"]),
  diagnosis: z.string(),
  changes: z.object({
    prompt: z.string().optional(),
    trigger: Trigger.optional(),
    scheduleText: z.string().optional(),
    addConnectors: z.array(z.object({ id: Id, title: z.string() })).optional(),
  }),
  status: z.enum(["diagnosing", "proposed", "applied", "dismissed"]),
  createdAt: IsoDate,
  decidedAt: IsoDate.nullable(),
});
export type RoutineFix = z.infer<typeof RoutineFix>;

// ---------- Connectors: Lua tool packages (§3) ----------

export const CredentialAttach = z.discriminatedUnion("type", [
  z.object({ type: z.literal("header"), header: z.string(), prefix: z.string().optional() }),
  z.object({ type: z.literal("bearer") }),
  z.object({ type: z.literal("query"), param: z.string() }),
  z.object({ type: z.literal("basic") }),
  z.object({
    type: z.literal("oauth"),
    scopes: z.array(z.string()),
    authorizeUrl: z.string(),
    tokenUrl: z.string(),
    /**
     * Added. "client_credentials": app-only OAuth. The bridge POSTs to tokenUrl with basic auth from
     * the two named secrets, caches the token until it expires, and sends it as a bearer. Absent or
     * "authorization_code": the secret named by the credential is the access token.
     */
    grant: z.enum(["authorization_code", "client_credentials"]).optional(),
    /**
     * Added. Secret names holding the client id and client secret. client_credentials: both required.
     * authorization_code: the user's own OAuth app; the user signs in and the host keeps and refreshes
     * their tokens (PKCE; the secret is optional for public clients).
     */
    clientIdSecret: z.string().optional(),
    clientSecretSecret: z.string().optional(),
    /** Added. How the token request sends the client: in the form body (default) or as basic auth. */
    tokenAuth: z.enum(["body", "basic"]).optional(),
    /** Added. Extra authorize-URL parameters, e.g. { access_type: "offline", prompt: "consent" } for Google refresh tokens. */
    authorizeParams: z.record(z.string(), z.string()).optional(),
  }),
]);
export type CredentialAttach = z.infer<typeof CredentialAttach>;

export const ConnectorToolDecl = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
  description: z.string(),
  effect: Effect,
  untrusted: z.boolean(), // returns third-party text
  idempotent: z.boolean(), // safe to repeat after an interruption
  movesMoney: z.boolean(), // refused outright
  input: z.record(z.string(), z.unknown()), // JSON Schema object
});
export type ConnectorToolDecl = z.infer<typeof ConnectorToolDecl>;

/**
 * A watch: `watches/<name>.lua` returns `function(state, params) return { events = {...}, state = newState } end`.
 * Polled host-side every `intervalSeconds` (at least 60) with read-only effect.
 */
export const ConnectorWatchDecl = z.object({
  name: z.string(),
  description: z.string(),
  intervalSeconds: z.number().int(),
  /** Added: words after "When <title> has", with {param} filled in, e.g. "new stories matching '{query}'". */
  label: z.string().optional(),
  /** Added: JSON Schema object for the routine-level params the watch takes. */
  params: z.record(z.string(), z.unknown()).optional(),
});
export type ConnectorWatchDecl = z.infer<typeof ConnectorWatchDecl>;

/** One event from a watch. `id` is stable: seen ids are never replayed. */
export const WatchEvent = z.object({ id: z.string(), title: z.string(), data: z.unknown() });
export type WatchEvent = z.infer<typeof WatchEvent>;

export const ConnectorManifest = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  title: z.string(),
  description: z.string(),
  /** Exact hosts, optionally with a path prefix: "api.example.com" or "api.example.com/v2". No wildcards. */
  hosts: z.array(z.string()).min(1),
  credentials: z.array(z.object({ name: z.string(), attach: CredentialAttach, hosts: z.array(z.string()).optional() })),
  rateLimit: z.object({ requests: z.number().int().positive(), perSeconds: z.number().int().positive() }),
  limits: z.object({
    timeoutMs: z.number().int().max(120_000),
    memoryMb: z.number().int().max(512),
    maxResponseBytes: z.number().int().max(5_000_000),
  }),
  tools: z.array(ConnectorToolDecl).min(1),
  watches: z.array(ConnectorWatchDecl).default([]),
});
export type ConnectorManifest = z.infer<typeof ConnectorManifest>;

export const ConnectorPackage = z.object({
  id: Id,
  name: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.enum(["draft", "active", "needs_reapproval", "removed"]),
  /** Ships with innbot, pre-approved: active from the start, needing only its credentials (additive). */
  builtin: z.boolean().optional(),
  activeHash: z.string().nullable(), // content+reach hash the user approved
  draftHash: z.string().nullable(),
  manifest: ConnectorManifest,
  files: z.record(z.string(), z.string()), // "tools/search.lua" -> source
  accounts: z.array(z.object({ id: Id, label: z.string(), isDefault: z.boolean() })),
  lastDriver: z.enum(["inngest-sandbox", "wasm"]).nullable(),
  createdByAgentId: Id.nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type ConnectorPackage = z.infer<typeof ConnectorPackage>;

export const ConnectorTestResult = z.object({
  tool: z.string(),
  ok: z.boolean(),
  output: z.string(),
  replayed: z.boolean(), // served from a recording, no network
  driver: z.enum(["inngest-sandbox", "wasm"]),
  durationMs: z.number(),
});
export type ConnectorTestResult = z.infer<typeof ConnectorTestResult>;

/** One recorded test of a connector version (additive): what went in, every HTTP call, what came out. */
export const ConnectorTestRun = z.object({
  id: Id,
  tool: z.string(),
  input: z.unknown(),
  ok: z.boolean(),
  output: z.string(), // pretty JSON or the error; secrets redacted, capped
  logs: z.array(z.string()),
  calls: z.array(
    z.object({
      method: z.string(),
      url: z.string(),
      status: z.number().int(), // 0 when the bridge refused it
      error: z.string().optional(),
      replayed: z.boolean().optional(),
    }),
  ),
  driver: z.enum(["inngest-sandbox", "wasm"]),
  replayed: z.boolean(),
  durationMs: z.number(),
  by: z.string(), // "You" or the agent's name
  createdAt: IsoDate,
});
export type ConnectorTestRun = z.infer<typeof ConnectorTestRun>;

/** What the activation card shows (§3.2 step 5). */
export const ActivationPlan = z.object({
  packageId: Id,
  hash: z.string(),
  hosts: z.array(z.string()),
  credentials: z.array(z.string()),
  rateLimit: z.string(),
  tools: z.array(z.object({ name: z.string(), effect: Effect, untrusted: z.boolean(), movesMoney: z.boolean() })),
  reachChanges: z.array(z.string()), // vs the active version
  /** Additive: where the user signs in, for credentials that use OAuth sign-in. */
  signIns: z.array(z.object({ credential: z.string(), at: z.string() })).optional(),
  /** Additive: tests of exactly this version, newest first, and the tools no test has run. */
  tests: z.array(ConnectorTestRun).optional(),
  untestedTools: z.array(z.string()).optional(),
});
export type ActivationPlan = z.infer<typeof ActivationPlan>;

// ---------- Memory (§5.2) ----------

export const Memory = z.object({
  id: Id,
  scope: z.enum(["user_profile", "agent_profile", "agent_private", "shared"]),
  agentId: Id.nullable(),
  text: z.string(),
  unverified: z.boolean(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  /** Added: kept by the user; the nightly tidy-up never removes, rewrites or flags it. */
  pinned: z.boolean().optional(),
  /** Added: the nightly tidy-up thinks it contradicts a newer note or looks outdated. */
  flag: z.enum(["contradicted", "outdated"]).nullable().optional(),
  flagNote: z.string().nullable().optional(),
  /** Added: team memory, learned in a team channel. Everyone's agents read it; admins edit it. */
  team: z.boolean().optional(),
});
export type Memory = z.infer<typeof Memory>;

/** Added: one weekly memory tidy-up of one group (about you, shared, or one agent's notes), undoable. */
export const MemoryConsolidation = z.object({
  id: Id,
  /** "user_profile" | "shared" | "agent:<agentId>". */
  groupKey: z.string(),
  agentId: Id.nullable(),
  week: z.string(),
  merged: z.number().int(),
  flagged: z.number().int(),
  /** Plain lines: what was merged into what, what was flagged and why. */
  lines: z.array(z.string()),
  undone: z.boolean(),
  createdAt: IsoDate,
});
export type MemoryConsolidation = z.infer<typeof MemoryConsolidation>;

// ---------- Living docs ----------

/** A workspace document the agents maintain (Positioning brief, Audience insights). */
export const Doc = z.object({
  id: Id,
  slug: z.string(),
  title: z.string(),
  body: z.string(), // markdown, sections are `## ` headings
  ownerAgentId: Id.nullable(),
  version: z.number().int(),
  updatedAt: IsoDate,
  updatedBy: z.string(), // "user" | "seed" | agent slug
  tainted: z.boolean(), // the latest version came from a tainted run (unverified)
});
export type Doc = z.infer<typeof Doc>;

/** One saved version. `body` is the doc after this save; the previous body is the version before. */
export const DocVersion = z.object({
  id: Id,
  docId: Id,
  version: z.number().int(),
  body: z.string(),
  author: z.string(), // "user" | "seed" | agent slug
  authorAgentId: Id.nullable(),
  note: z.string(),
  section: z.string().nullable(),
  unverified: z.boolean(),
  runId: Id.nullable(),
  createdAt: IsoDate,
});
export type DocVersion = z.infer<typeof DocVersion>;

// ---------- Oversight (§5.5) ----------

export const LedgerEntry = z.object({
  id: Id,
  seq: z.number().int(),
  kind: z.enum(["approval", "effect", "grant", "activation", "connection", "memory_write", "secret", "routine", "agent", "doc", "workspace"]),
  summary: z.string(),
  actor: z.string(), // "user" | agent slug
  /** Added (accounts): the human who did it, and on whose behalf. Absent on entries from before accounts. */
  actorUserId: z.string().nullable().optional(),
  initiatorUserId: z.string().nullable().optional(),
  ref: z.object({ type: z.string(), id: Id }).nullable(),
  data: z.unknown(),
  prevHash: z.string(),
  hash: z.string(),
  createdAt: IsoDate,
});
export type LedgerEntry = z.infer<typeof LedgerEntry>;

export const TaskItem = z.object({
  id: Id,
  group: z.enum(["needs_you", "running", "queued", "held", "scheduled", "waiting", "failed"]),
  title: z.string(),
  agentId: Id.nullable(),
  channelId: Id.nullable(),
  ref: z.object({ type: z.string(), id: Id }),
  at: IsoDate,
});
export type TaskItem = z.infer<typeof TaskItem>;

export const Settings = z.object({
  globalAutonomy: Autonomy,
  initiativeDial: z.number().int().min(-2).max(2), // quieter <-> louder
  vacation: z.boolean(),
  quietHours: z.object({ start: z.string(), end: z.string() }),
  timezone: z.string(),
  showReasoning: z.boolean(),
  /** How hard models think before answering (sent as reasoning effort where supported). */
  thinking: z.enum(["off", "low", "medium", "high"]),
  dailySpendCapUsd: z.number().nullable(),
  defaultModel: z.string(),
  /** For quick background calls: routing, web reading, summaries, memory. "provider:model". */
  fastModel: z.string(),
  /** Added: quick choices and yes/no calls. "openrouter:…" uses the Decisions API; "fast" uses the fast model. Server default openrouter:liquid/d1.2-ultra. */
  decisionModel: z.string().optional(),
  /** Added: Home and DMs start a new session after this many idle hours (§5.1). Server default 6. */
  sessionIdleHours: z.number().min(1).max(168).optional(),
  /** Added: weekly memory tidy-up (merge duplicates, flag contradictions). Default on. */
  memoryTidy: z.boolean().optional(),
  /** Added: weekly check for stale doc sections; wakes the doc's agent to refresh them. Default on. */
  docRefresh: z.boolean().optional(),
  /** Added: offer a routine when the same kind of request repeats. Default on. */
  suggestRoutines: z.boolean().optional(),
  /** Added: a short "While you were away" brief in Home, at most once a day. Default on. */
  awayBrief: z.boolean().optional(),
  /** Added: suggest New topic when a message in Home or a DM changes subject. Default on. */
  topicShiftHints: z.boolean().optional(),
  /** Additive. Agents diagnose routines that keep failing or come back empty and propose a fix. Missing means on. */
  selfHealing: z.boolean().optional(),
});
export type Settings = z.infer<typeof Settings>;

export const ModelProvider = z.object({
  id: Id,
  kind: z.enum(["anthropic", "openai", "openai_compatible", "openrouter"]),
  label: z.string(),
  baseUrl: z.string().nullable(),
  keySet: z.boolean(),
  models: z.array(z.object({ id: z.string(), label: z.string(), contextWindow: z.number().nullable() })),
});
export type ModelProvider = z.infer<typeof ModelProvider>;

// ---------- MCP servers (§3.5, §13) — additive ----------

/** Only remote servers over Streamable HTTP (what `tool.mcp()` speaks). */
export const McpTransport = z.enum(["streamable_http"]);
export type McpTransport = z.infer<typeof McpTransport>;

/** Secret names follow the secrets rule (write-only, per user). */
export const SecretName = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);

/** How innbot authenticates to a server. Credentials are always named secrets, never plain values. */
export const McpAuth = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  /** `Authorization: Bearer <secret>` from the caller's own secret. */
  z.object({ type: z.literal("bearer"), secret: SecretName }),
  /** Another header (e.g. `x-api-key`) from the caller's own secret. */
  z.object({ type: z.literal("header"), header: z.string().regex(/^[A-Za-z0-9-]{1,64}$/), secret: SecretName }),
  /** Per-user OAuth (each person signs in as themselves), via the SDK. */
  z.object({ type: z.literal("oauth"), scopes: z.array(z.string()).optional() }),
]);
export type McpAuth = z.infer<typeof McpAuth>;

export const McpToolInfo = z.object({
  /** The server's own name for it. Agents see it as `<server>_<tool>`. */
  name: z.string(),
  description: z.string(),
  /** From the server's annotations: readOnlyHint → read, destructiveHint → destructive, otherwise write. */
  effect: Effect,
});
export type McpToolInfo = z.infer<typeof McpToolInfo>;

export const McpTestResult = z.object({
  ok: z.boolean(),
  /** One plain line: "Connected — Notion, 12 tools", or what went wrong. */
  message: z.string(),
  /** The name the server reports about itself, when it says. */
  serverName: z.string().nullable(),
  tools: z.array(McpToolInfo),
  /** OAuth server and this user hasn't signed in yet. */
  needsSignIn: z.boolean(),
  at: IsoDate,
});
export type McpTestResult = z.infer<typeof McpTestResult>;

export const McpServer = z.object({
  id: Id,
  /** Lowercase; prefixes its tools (`<name>_<tool>`). */
  name: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
  url: z.string(),
  transport: McpTransport,
  auth: McpAuth,
  enabled: z.boolean(),
  lastTest: McpTestResult.nullable(),
  /** OAuth only: whether the current user has signed in. */
  signedIn: z.boolean().nullable(),
  /** Agents (of this user) that have it in their tool scope. */
  agentIds: z.array(Id),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type McpServer = z.infer<typeof McpServer>;

// ---------- Skills (§3.5) — additive ----------

/** A skill name: becomes `open_skill({ name })` and a folder name in a sandbox. */
export const SkillName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const Skill = z.object({
  id: Id,
  name: SkillName,
  description: z.string(),
  /** The instructions: SKILL.md without its front matter. */
  body: z.string(),
  /** Optional extra files, by path inside the skill's folder (text only). */
  files: z.record(z.string(), z.string()),
  /** A draft does nothing until the user publishes it. */
  status: z.enum(["draft", "published"]),
  source: z.enum(["seed", "user", "agent", "offer"]),
  /** For a skill saved from a run's offer. */
  fromRunId: Id.nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Skill = z.infer<typeof Skill>;

export const SkillOffer = z.object({
  runId: Id,
  status: z.enum(["offered", "accepted", "dismissed"]),
  skillId: Id.nullable(),
});
export type SkillOffer = z.infer<typeof SkillOffer>;

/**
 * "Connect <app>?" (additive): an agent couldn't reach a service and offers a way in. `route` is the
 * host's pick: Composio's sign-in when Composio is active for the agent, else a connector draft.
 * Adding an MCP server is always offered as well. One offer per app per conversation.
 */
export const ConnectionOffer = z.object({
  id: Id,
  app: z.string(),
  reason: z.string(),
  agentId: Id,
  channelId: Id,
  route: z.enum(["composio", "build"]),
  status: z.enum(["offered", "accepted", "dismissed"]),
  choice: z.enum(["composio", "mcp", "build"]).nullable(),
  createdAt: IsoDate,
});
export type ConnectionOffer = z.infer<typeof ConnectionOffer>;
/** Added: a proposed routine for work the user keeps asking for. Accepting creates it. */
export const RoutineOffer = z.object({
  id: Id,
  status: z.enum(["offered", "accepted", "dismissed"]),
  name: z.string(),
  prompt: z.string(),
  cron: z.string(),
  scheduleText: z.string(),
  agentId: Id,
  agentName: z.string(),
  /** Why it's offered, e.g. "You asked for this 4 times in 2 weeks." */
  reason: z.string(),
  routineId: Id.nullable(),
});
export type RoutineOffer = z.infer<typeof RoutineOffer>;

/** Added: a "New topic?" hint. Accepting starts a new topic in its channel. */
export const TopicShiftHint = z.object({
  id: Id,
  channelId: Id,
  status: z.enum(["offered", "accepted", "dismissed"]),
});
export type TopicShiftHint = z.infer<typeof TopicShiftHint>;
