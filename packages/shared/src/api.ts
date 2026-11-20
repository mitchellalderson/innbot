// REST contract. Base path: /api. JSON in, JSON out. Errors: { error: { code, message } } with 4xx/5xx.
// The web client and the server both import these schemas; the server validates bodies with them.
import { z } from "zod";
import {
  AgentSharing,
  Person,
  FileRef,
  ActivationPlan,
  Agent,
  AgentConfig,
  AgentSummary,
  Approval,
  ApprovalScope,
  Grant,
  Autonomy,
  Channel,
  ConnectorPackage,
  Doc,
  DocVersion,
  ConnectorTestResult,
  Initiative,
  LedgerEntry,
  Memory,
  MemoryConsolidation,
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
  TaskItem,
  ToolCall,
  Trigger,
  Wait,
  WorkCard,
  McpAuth,
  McpServer,
  McpTestResult,
  Skill,
  SkillOffer,
  ConnectionOffer,
  RoutineOffer,
  TopicShiftHint,
  RoutineFix,
} from "./domain";

export const ApiError = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

// ---- Bootstrap: one call the app makes on open and after every reconnect (§14) ----
export const BootstrapResponse = z.object({
  serverVersion: z.string(),
  settings: Settings,
  agents: z.array(AgentSummary),
  channels: z.array(Channel),
  homeChannelId: z.string(),
  waitingTotal: z.number().int(),
  fleet: z.object({ needsYou: z.number().int(), working: z.number().int() }),
  spendToday: z.object({ usd: z.number(), capUsd: z.number().nullable() }),
  modelReady: z.boolean(), // false -> inline setup (§14)
  connectorDriver: z.enum(["inngest-sandbox", "wasm"]),
  features: z.array(z.string()), // hidden-if-absent (§6.10), e.g. "webhooks", "mcp", "gateways"
  /** Added (accounts): who is signed in and which workspace this bootstrap is for. */
  account: z
    .object({
      authMode: z.enum(["none", "clerk"]),
      userId: z.string(),
      workspaceId: z.string(),
      workspaceName: z.string(),
      personal: z.boolean(),
      role: z.enum(["owner", "admin", "member"]),
    })
    .optional(),
});

// ---- Agents ----
export const CreateAgentBody = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  starter: z.string().optional(),
  model: z.string().optional(),
  config: AgentConfig.partial().optional(),
});
export const UpdateAgentBody = z.object({
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  avatar: Agent.shape.avatar.optional(),
  config: AgentConfig.partial().optional(),
});
export const AgentDeleteImpact = z.object({
  blockers: z.array(z.string()), // running work, writes waiting
  routines: z.array(z.object({ id: z.string(), name: z.string() })),
});
export const DeleteAgentBody = z.object({
  routineActions: z.record(z.string(), z.union([z.object({ reassignTo: z.string() }), z.literal("delete")])),
});

// ---- Channels and messages ----
export const CreateChannelBody = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/),
  title: z.string(),
  instructions: z.string().nullable().optional(),
  leadAgentId: z.string().optional(),
  memberAgentIds: z.array(z.string()).optional(),
  /** Accounts phase 2 (additive): people to invite (members of the workspace). */
  memberUserIds: z.array(z.string()).optional(),
});
export const UpdateChannelBody = CreateChannelBody.partial().extend({
  agentWakes: z.boolean().optional(),
  /** Older name for replyMode: true = "every", false = "one". replyMode wins if both are sent. */
  letAgentsDecide: z.boolean().optional(),
  /** Additive: see Channel.replyMode. */
  replyMode: z.enum(["one", "every"]).optional(),
  /** Additive: see Channel.replyRule. An empty string or null clears it. */
  replyRule: z.string().max(500).nullable().optional(),
  archived: z.boolean().optional(),
  workingFolder: z.string().nullable().optional(),
});

/** GET /channels/:id/timeline?before=<postId>&limit=50 */
export const TimelineResponse = z.object({
  posts: z.array(Post),
  workCards: z.array(WorkCard), // for DMs/Home; topic channels show posts only (§8.3)
  batches: z.array(SubagentBatch),
  approvals: z.array(Approval),
  secretRequests: z.array(SecretRequest),
  outbox: z.array(OutboxItem),
  waits: z.array(Wait),
  activeRuns: z.array(Run),
  hasMore: z.boolean(),
});

export const SendMessageBody = z.object({
  /** May be empty when files are attached; the server requires text or files. */
  text: z.string(),
  /** Files uploaded first with POST /files (status ready or processing). */
  fileIds: z.array(z.string()).max(10).optional(),
  quotePostId: z.string().optional(),
  clientId: z.string(), // idempotency for retry ("Not sent" → Retry)
});
export const SendMessageResponse = z.object({
  post: Post,
  queuedFor: z.array(z.string()), // agent ids that will read it at their next step
  startedRuns: z.array(z.string()),
});

// ---- Runs ----
export const RunDetail = z.object({ run: Run, toolCalls: z.array(ToolCall), children: z.array(Run) });

// ---- Approvals, outbox, secrets ----
export const AnswerApprovalBody = z.object({
  decision: z.enum(["approve", "deny"]),
  scope: ApprovalScope.optional(),
  note: z.string().optional(),
});
export const AnswerOutboxBody = z.object({
  decision: z.enum(["approve", "reject", "discard"]),
  editedInput: z.unknown().optional(),
  note: z.string().optional(),
});
export const AnswerSecretBody = z.object({ value: z.string().optional(), skip: z.boolean().optional() });
export const SetSecretBody = z.object({ name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/), value: z.string().min(1) });

// ---- Routines ----
export const UpsertRoutineBody = z.object({
  agentId: z.string(),
  name: z.string(),
  prompt: z.string(),
  trigger: Trigger,
  postToChannelId: z.string(),
  alsoSendTo: z.array(z.string()).default([]),
  initiative: Initiative.default("digest"),
  quietHours: Routine.shape.quietHours.default(null),
  urgent: z.boolean().default(false),
  gate: z.string().nullable().default(null),
  caps: Routine.shape.caps.default({ runsPerDay: null, usdPerDay: null, tokensPerRun: null }),
  autonomy: Autonomy.nullable().default(null),
});
export const SchedulePreview = z.object({ text: z.string(), next: z.array(z.string()) });
export const CreateRoutineResponse = z.object({
  routine: Routine,
  webhookSecret: z.string().nullable(), // shown once
});

// ---- Connectors ----
export const ConnectorDraftBody = z.object({
  manifest: z.unknown(), // validated server-side with ConnectorManifest
  files: z.record(z.string(), z.string()),
});
export const ConnectorValidation = z.object({
  ok: z.boolean(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
  hash: z.string().nullable(),
});
export const ConnectorTestBody = z.object({ tool: z.string(), input: z.unknown(), account: z.string().optional() });

// ---- MCP servers (additive) ----
export const McpServerBody = z.object({
  name: McpServer.shape.name,
  url: z.string().url(),
  auth: McpAuth,
  enabled: z.boolean().optional(),
});
export const McpTestBody = z.object({ url: z.string().url(), auth: McpAuth, name: z.string().optional() });

// ---- Skills (additive) ----
/** A whole SKILL.md (front matter + body). */
export const SkillBody = z.object({ markdown: z.string().min(1).max(100_000), files: z.record(z.string(), z.string()).optional() });
export const SkillDeleteImpact = z.object({
  /** Agents that list it by name in their tool scope. */
  agents: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Agents with "all skills" that will stop seeing it. */
  allSkillsAgents: z.number().int(),
});

// ---- Living docs ----
export const UpdateDocBody = z.object({ body: z.string(), note: z.string().max(200).optional() });
export const RevertDocBody = z.object({ versionId: z.string() });

// ---- Misc ----
export const UsageResponse = z.object({
  today: z.object({ usd: z.number(), inputTokens: z.number(), outputTokens: z.number(), cacheHitRate: z.number() }),
  byRoutine: z.array(z.object({ routineId: z.string(), name: z.string(), usdToday: z.number(), capUsd: z.number().nullable() })),
  byAgent: z.array(z.object({ agentId: z.string(), usdToday: z.number() })),
});
export const LedgerResponse = z.object({ intact: z.boolean(), count: z.number().int(), entries: z.array(LedgerEntry) });

/**
 * Route table. Paths are relative to /api. `:param` segments.
 * Server implements every route; the web mock implements the same table.
 */
export const routes = {
  bootstrap: { method: "GET", path: "/bootstrap", res: BootstrapResponse },

  listStarters: { method: "GET", path: "/starters", res: z.array(Starter) },
  listAgents: { method: "GET", path: "/agents", res: z.array(AgentSummary) },
  getAgent: { method: "GET", path: "/agents/:id", res: Agent },
  createAgent: { method: "POST", path: "/agents", body: CreateAgentBody, res: Agent },
  updateAgent: { method: "PATCH", path: "/agents/:id", body: UpdateAgentBody, res: Agent },
  reinferRole: { method: "POST", path: "/agents/:id/reinfer-role", res: Agent },
  archiveAgent: { method: "POST", path: "/agents/:id/archive", res: Agent },
  unarchiveAgent: { method: "POST", path: "/agents/:id/unarchive", res: Agent },
  agentDeleteImpact: { method: "GET", path: "/agents/:id/delete-impact", res: AgentDeleteImpact },
  deleteAgent: { method: "POST", path: "/agents/:id/delete", body: DeleteAgentBody, res: z.object({ ok: z.boolean() }) },
  agentRecentWork: { method: "GET", path: "/agents/:id/recent-work", res: z.array(z.object({ kind: z.enum(["delegated", "routine"]), title: z.string(), channelId: z.string(), postId: z.string().nullable(), at: z.string() })) },
  agentMemory: { method: "GET", path: "/agents/:id/memory", res: z.array(Memory) },
  agentTools: { method: "GET", path: "/agents/:id/tools", res: z.array(z.object({ name: z.string(), source: z.string(), effect: z.string(), effectText: z.string() })) },

  listChannels: { method: "GET", path: "/channels", res: z.array(Channel) },
  createChannel: { method: "POST", path: "/channels", body: CreateChannelBody, res: Channel },
  updateChannel: { method: "PATCH", path: "/channels/:id", body: UpdateChannelBody, res: Channel },
  addMembers: { method: "POST", path: "/channels/:id/members", body: z.object({ agentIds: z.array(z.string()) }), res: Channel },
  /** Additive: takes several agents out of a topic channel at once. Not the lead (pick a new one first). */
  removeMembers: { method: "POST", path: "/channels/:id/members/remove", body: z.object({ agentIds: z.array(z.string()).min(1) }), res: Channel },
  timeline: { method: "GET", path: "/channels/:id/timeline", res: TimelineResponse },
  sendMessage: { method: "POST", path: "/channels/:id/messages", body: SendMessageBody, res: SendMessageResponse },
  newTopic: { method: "POST", path: "/channels/:id/new-topic", res: z.object({ ok: z.boolean() }) },
  markRead: { method: "POST", path: "/channels/:id/read", res: z.object({ ok: z.boolean() }) },
  answerSuggestion: { method: "POST", path: "/channel-suggestions/:id", body: z.object({ accept: z.boolean(), move: z.array(z.string()).default([]) }), res: z.object({ channel: Channel.nullable() }) },
  // Accounts phase 2 (additive)
  people: { method: "GET", path: "/people", res: z.array(Person) },
  addPeople: { method: "POST", path: "/channels/:id/people", body: z.object({ userIds: z.array(z.string()) }), res: Channel },
  removePerson: { method: "DELETE", path: "/channels/:id/people/:userId", res: z.object({ ok: z.boolean() }) },
  agentSharing: { method: "GET", path: "/agents/:id/sharing", res: AgentSharing },
  setAgentSharing: { method: "PUT", path: "/agents/:id/sharing", body: AgentSharing, res: AgentSharing },
  removeMember: { method: "POST", path: "/members/:userId/remove", res: z.object({ ok: z.boolean(), agents: z.number(), routines: z.number(), files: z.number(), secrets: z.number(), channels: z.number() }) },
  moveConversation: { method: "POST", path: "/conversations/:id/move", body: z.object({ toChannelId: z.string() }), res: z.object({ ok: z.boolean() }) },

  getRun: { method: "GET", path: "/runs/:id", res: RunDetail },
  stopRun: { method: "POST", path: "/runs/:id/stop", res: z.object({ ok: z.boolean() }) },
  messageRun: { method: "POST", path: "/runs/:id/message", body: z.object({ text: z.string() }), res: z.object({ ok: z.boolean() }) },
  answerChildQuestion: { method: "POST", path: "/runs/:id/answer", body: z.object({ text: z.string() }), res: z.object({ ok: z.boolean() }) },

  answerApproval: { method: "POST", path: "/approvals/:id", body: AnswerApprovalBody, res: Approval },
  answerOutbox: { method: "POST", path: "/outbox/:id", body: AnswerOutboxBody, res: OutboxItem },
  answerSecret: { method: "POST", path: "/secret-requests/:id", body: AnswerSecretBody, res: SecretRequest },
  /** Additive: standing "always" grants, and revoking one. */
  listGrants: { method: "GET", path: "/grants", res: z.array(Grant) },
  revokeGrant: { method: "POST", path: "/grants/:id/revoke", res: z.object({ ok: z.boolean() }) },
  listSecrets: { method: "GET", path: "/secrets", res: z.array(SecretMeta) },
  /** Additive: what the organisation does, read by every agent. Admins change it. */
  getWorkspaceContext: { method: "GET", path: "/workspace/context", res: z.object({ text: z.string(), updatedAt: z.string().nullable(), canEdit: z.boolean() }) },
  setWorkspaceContext: { method: "PUT", path: "/workspace/context", body: z.object({ text: z.string().max(2000) }), res: z.object({ text: z.string(), updatedAt: z.string().nullable(), canEdit: z.boolean() }) },
  setSecret: { method: "POST", path: "/secrets", body: SetSecretBody, res: SecretMeta },
  deleteSecret: { method: "DELETE", path: "/secrets/:name", res: z.object({ ok: z.boolean() }) },

  listRoutines: { method: "GET", path: "/routines", res: z.array(Routine) }, // ?agentId=&channelId=
  createRoutine: { method: "POST", path: "/routines", body: UpsertRoutineBody, res: CreateRoutineResponse },
  updateRoutine: { method: "PATCH", path: "/routines/:id", body: UpsertRoutineBody.partial(), res: Routine },
  runRoutineNow: { method: "POST", path: "/routines/:id/run", res: z.object({ runId: z.string() }) },
  pauseRoutine: { method: "POST", path: "/routines/:id/pause", res: Routine },
  resumeRoutine: { method: "POST", path: "/routines/:id/resume", res: Routine },
  deleteRoutine: { method: "DELETE", path: "/routines/:id", res: z.object({ ok: z.boolean() }) },
  previewSchedule: { method: "POST", path: "/routines/preview", body: z.object({ trigger: Trigger }), res: SchedulePreview },
  cancelWait: { method: "POST", path: "/waits/:id/cancel", res: Wait },

  listConnectors: { method: "GET", path: "/connectors", res: z.array(ConnectorPackage) },
  getConnector: { method: "GET", path: "/connectors/:id", res: ConnectorPackage },
  saveConnectorDraft: { method: "POST", path: "/connectors/:id/draft", body: ConnectorDraftBody, res: ConnectorValidation },
  testConnector: { method: "POST", path: "/connectors/:id/test", body: ConnectorTestBody, res: ConnectorTestResult },
  activationPlan: { method: "GET", path: "/connectors/:id/activation", res: ActivationPlan },
  activateConnector: { method: "POST", path: "/connectors/:id/activate", body: z.object({ hash: z.string() }), res: ConnectorPackage },
  removeConnector: { method: "DELETE", path: "/connectors/:id", res: z.object({ ok: z.boolean() }) },
  // OAuth sign-in for a connector's credentials (additive). Tokens stay on the server, per person.
  connectorOAuthStatus: {
    method: "GET",
    path: "/connectors/:id/oauth",
    res: z.array(z.object({ credential: z.string(), at: z.string(), ready: z.boolean(), signedIn: z.boolean(), expiresAt: z.string().nullable(), needs: z.array(z.string()) })),
  },
  connectorOAuthStart: {
    method: "POST",
    path: "/connectors/:id/oauth/start",
    body: z.object({ credential: z.string().optional() }),
    res: z.object({ url: z.string(), expiresAt: z.string() }),
  },
  connectorOAuthSignOut: { method: "DELETE", path: "/connectors/:id/oauth/:credential", res: z.object({ ok: z.boolean() }) },

  // MCP servers (additive). Every add and edit is tested first; nothing is saved if the test fails.
  listMcpServers: { method: "GET", path: "/mcp-servers", res: z.array(McpServer) },
  testMcpDraft: { method: "POST", path: "/mcp-servers/test", body: McpTestBody, res: McpTestResult },
  addMcpServer: { method: "POST", path: "/mcp-servers", body: McpServerBody, res: McpServer },
  updateMcpServer: { method: "PATCH", path: "/mcp-servers/:id", body: McpServerBody.partial(), res: McpServer },
  retestMcpServer: { method: "POST", path: "/mcp-servers/:id/test", res: McpServer },
  signInMcpServer: { method: "POST", path: "/mcp-servers/:id/sign-in", res: z.object({ url: z.string() }) },
  signOutMcpServer: { method: "POST", path: "/mcp-servers/:id/sign-out", res: McpServer },
  mcpServerDeleteImpact: { method: "GET", path: "/mcp-servers/:id/delete-impact", res: z.object({ agents: z.array(z.object({ id: z.string(), name: z.string() })) }) },
  deleteMcpServer: { method: "DELETE", path: "/mcp-servers/:id", res: z.object({ ok: z.boolean() }) },
  // GET /mcp/callback finishes a per-user OAuth sign-in (public; tied to the browser that opened the link).

  // Skills (additive). A draft does nothing until published.
  listSkills: { method: "GET", path: "/skills", res: z.array(Skill) },
  getSkill: { method: "GET", path: "/skills/:id", res: Skill },
  createSkill: { method: "POST", path: "/skills", body: SkillBody, res: Skill },
  updateSkill: { method: "PUT", path: "/skills/:id", body: SkillBody, res: Skill },
  publishSkill: { method: "POST", path: "/skills/:id/publish", res: Skill },
  unpublishSkill: { method: "POST", path: "/skills/:id/unpublish", res: Skill },
  skillDeleteImpact: { method: "GET", path: "/skills/:id/delete-impact", res: SkillDeleteImpact },
  deleteSkill: { method: "DELETE", path: "/skills/:id", res: z.object({ ok: z.boolean() }) },
  getSkillOffer: { method: "GET", path: "/skill-offers/:runId", res: SkillOffer },
  acceptSkillOffer: { method: "POST", path: "/skill-offers/:runId/accept", res: Skill },
  dismissSkillOffer: { method: "POST", path: "/skill-offers/:runId/dismiss", res: SkillOffer },
  /** Additive: the "Connect <app>?" card. Accept with a choice, or dismiss. */
  getConnectionOffer: { method: "GET", path: "/connection-offers/:id", res: ConnectionOffer },
  answerConnectionOffer: {
    method: "POST",
    path: "/connection-offers/:id",
    body: z.object({ choice: z.enum(["composio", "mcp", "build", "dismiss"]) }),
    res: ConnectionOffer,
  },

  // Proactive help (additive): routine offers, "New topic?" hints, and a presence ping that may
  // trigger the day's "While you were away" brief.
  getRoutineOffer: { method: "GET", path: "/routine-offers/:id", res: RoutineOffer },
  acceptRoutineOffer: { method: "POST", path: "/routine-offers/:id/accept", res: RoutineOffer },
  dismissRoutineOffer: { method: "POST", path: "/routine-offers/:id/dismiss", res: RoutineOffer },
  getTopicShift: { method: "GET", path: "/topic-shifts/:id", res: TopicShiftHint },
  acceptTopicShift: { method: "POST", path: "/topic-shifts/:id/accept", res: TopicShiftHint },
  dismissTopicShift: { method: "POST", path: "/topic-shifts/:id/dismiss", res: TopicShiftHint },
  presence: { method: "POST", path: "/presence", res: z.object({ ok: z.boolean(), brief: z.boolean() }) },
  // Additive: self-healing routines. A proposed fix is applied or dismissed by the user, never silently.
  getRoutineFix: { method: "GET", path: "/routine-fixes/:id", res: RoutineFix },
  applyRoutineFix: { method: "POST", path: "/routine-fixes/:id/apply", res: RoutineFix },
  dismissRoutineFix: { method: "POST", path: "/routine-fixes/:id/dismiss", res: RoutineFix },

  listMemory: { method: "GET", path: "/memory", res: z.array(Memory) },
  updateMemory: { method: "PATCH", path: "/memory/:id", body: z.object({ text: z.string() }), res: Memory },
  deleteMemory: { method: "DELETE", path: "/memory/:id", res: z.object({ ok: z.boolean() }) },
  /** Added: keep a note (the weekly tidy-up never touches kept notes). */
  pinMemory: { method: "POST", path: "/memory/:id/pin", body: z.object({ pinned: z.boolean() }), res: Memory },
  /** Added: recent weekly tidy-ups, newest first, with undo. */
  listConsolidations: { method: "GET", path: "/memory/consolidations", res: z.array(MemoryConsolidation) },
  undoConsolidation: { method: "POST", path: "/memory/consolidations/:id/undo", res: MemoryConsolidation },

  // `:id` is a doc id or slug.
  listDocs: { method: "GET", path: "/docs", res: z.array(Doc) },
  getDoc: { method: "GET", path: "/docs/:id", res: Doc },
  docHistory: { method: "GET", path: "/docs/:id/history", res: z.array(DocVersion) },
  updateDoc: { method: "PUT", path: "/docs/:id", body: UpdateDocBody, res: Doc },
  revertDoc: { method: "POST", path: "/docs/:id/revert", body: RevertDocBody, res: Doc },
  docDeleteImpact: { method: "GET", path: "/docs/:id/delete-impact", res: z.object({ versions: z.number().int(), routines: z.array(z.object({ id: z.string(), name: z.string() })) }) },
  deleteDoc: { method: "DELETE", path: "/docs/:id", res: z.object({ ok: z.boolean() }) },

  // Files. Upload is multipart (field "file"), so it has no JSON body schema here: the client
  // posts FormData to POST /api/files and gets { file: FileRef } back.
  getFile: { method: "GET", path: "/files/:id", res: FileRef },
  /** Extracted text, a slice of it: ?from=0&to=20000 (characters). */
  fileText: { method: "GET", path: "/files/:id/text", res: z.object({ text: z.string(), from: z.number().int(), to: z.number().int(), total: z.number().int() }) },
  // GET /files/:id/content streams the original bytes (for previews and Download).

  tasks: { method: "GET", path: "/tasks", res: z.array(TaskItem) },
  usage: { method: "GET", path: "/usage", res: UsageResponse },
  ledger: { method: "GET", path: "/ledger", res: LedgerResponse },
  getSettings: { method: "GET", path: "/settings", res: Settings },
  updateSettings: { method: "PATCH", path: "/settings", body: Settings.partial(), res: Settings },
  listProviders: { method: "GET", path: "/providers", res: z.array(ModelProvider) },
  saveProvider: { method: "POST", path: "/providers", body: z.object({ kind: ModelProvider.shape.kind, label: z.string(), baseUrl: z.string().nullable(), apiKey: z.string() }), res: z.object({ ok: z.boolean(), message: z.string(), provider: ModelProvider.nullable() }) },
} as const;

export type Routes = typeof routes;
export type RouteName = keyof Routes;
