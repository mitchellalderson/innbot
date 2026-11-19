// Row → domain mappers. The API and SSE only ever send these shapes.
import type {
  Approval,
  OutboxItem,
  Post,
  Routine,
  Run,
  SecretRequest,
  SubagentBatch,
  ToolCall,
  Wait,
  WorkCard,
  Memory,
} from "@innbot/shared";
import type { schema } from "../db/client";
import { iso } from "../lib/ids";
import { scheduleText } from "../lib/schedule";
import { env } from "../env";
import { TEAM_OWNER } from "../db/scope";

type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];

export const toPost = (r: Row<typeof schema.posts>): Post => ({
  id: r.id,
  channelId: r.channelId,
  conversationId: r.conversationId,
  sessionId: r.sessionId,
  kind: r.kind as Post["kind"],
  authorAgentId: r.authorAgentId,
  authorUserId: r.authorUserId ?? null,
  authorLabel: r.authorLabel,
  text: r.text,
  mentions: r.mentions,
  mentionUserIds: r.mentionUserIds ?? [],
  quotePostId: r.quotePostId,
  runId: r.runId,
  tainted: r.tainted,
  needsYou: r.needsYou,
  urgent: r.urgent,
  attachments: r.attachments,
  reasoningMs: r.reasoningMs,
  reasoning: r.reasoning ?? null,
  createdAt: r.createdAt.toISOString(),
});

export const toRun = (r: Row<typeof schema.runs>): Run => ({
  id: r.id,
  conversationId: r.conversationId,
  agentId: r.agentId,
  configVersion: r.configVersion,
  parentRunId: r.parentRunId,
  routineId: r.routineId,
  inngestRunId: r.inngestRunId,
  status: r.status as Run["status"],
  phase: r.phase as Run["phase"],
  phaseDetail: r.phaseDetail,
  autonomy: r.autonomy,
  tainted: r.tainted,
  depth: r.depth,
  startedAt: r.startedAt.toISOString(),
  endedAt: iso(r.endedAt),
  error: r.error,
  usage: r.usage,
  modelsUsed: r.modelsUsed,
});

export const toToolCall = (r: Row<typeof schema.toolCalls>): ToolCall => ({
  id: r.id,
  runId: r.runId,
  turn: r.turn,
  name: r.name,
  summary: r.summary,
  effect: r.effect,
  input: r.input,
  output: r.output,
  status: r.status as ToolCall["status"],
  untrusted: r.untrusted,
  startedAt: r.startedAt.toISOString(),
  endedAt: iso(r.endedAt),
});

export const toWorkCard = (r: Row<typeof schema.workCards>, calls: Row<typeof schema.toolCalls>[]): WorkCard => ({
  id: r.id,
  runId: r.runId,
  channelId: r.channelId,
  afterPostId: r.afterPostId,
  calls: calls.filter((c) => c.workCardId === r.id).map(toToolCall),
  startedAt: r.startedAt.toISOString(),
  endedAt: iso(r.endedAt),
});

export const toBatch = (r: Row<typeof schema.subagentBatches>): SubagentBatch => ({
  id: r.id,
  parentRunId: r.parentRunId,
  kind: r.kind,
  children: r.children,
  createdAt: r.createdAt.toISOString(),
});

export const toApproval = (r: Row<typeof schema.approvals>): Approval => ({
  id: r.id,
  runId: r.runId,
  conversationId: r.conversationId,
  channelId: r.channelId,
  askingAgentId: r.askingAgentId,
  askingLabel: r.askingLabel,
  tool: r.tool,
  effect: r.effect,
  summary: r.summary,
  reason: r.reason,
  input: r.input,
  account: r.account,
  host: r.host,
  allowedScopes: r.allowedScopes,
  taintNote: r.taintNote,
  status: r.status,
  answeredScope: r.answeredScope,
  ...(r.suggestAlways ? { suggestAlways: true } : {}),
  createdAt: r.createdAt.toISOString(),
});

export const toOutbox = (r: Row<typeof schema.outbox>): OutboxItem => ({
  id: r.id,
  approvalId: r.approvalId,
  conversationId: r.conversationId,
  channelId: r.channelId,
  tool: r.tool,
  summary: r.summary,
  input: r.input,
  status: r.status as OutboxItem["status"],
  note: r.note,
  expiresAt: r.expiresAt.toISOString(),
  createdAt: r.createdAt.toISOString(),
});

export const toSecretRequest = (r: Row<typeof schema.secretRequests>): SecretRequest => ({
  id: r.id,
  runId: r.runId,
  channelId: r.channelId,
  agentId: r.agentId,
  name: r.name,
  reason: r.reason,
  status: r.status,
  ...(r.replace ? { replace: true } : {}),
  createdAt: r.createdAt.toISOString(),
});

export const toWait = (r: Row<typeof schema.waits>): Wait => ({
  id: r.id,
  agentId: r.agentId,
  conversationId: r.conversationId,
  description: r.description,
  kind: r.kind,
  expiresAt: r.expiresAt.toISOString(),
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  ...(r.origin === "loop" ? { origin: "loop" as const } : {}),
  ...(r.tainted ? { tainted: true } : {}),
});

export const toRoutine = (r: Row<typeof schema.routines>): Routine => ({
  id: r.id,
  agentId: r.agentId,
  createdByAgentId: r.createdByAgentId,
  name: r.name,
  prompt: r.prompt,
  trigger: r.trigger,
  postToChannelId: r.postToChannelId,
  alsoSendTo: r.alsoSendTo,
  initiative: r.initiative,
  quietHours: r.quietHours ?? null,
  urgent: r.urgent,
  gate: r.gate,
  caps: r.caps,
  autonomy: r.autonomy ?? null,
  paused: r.paused,
  pausedReason: r.pausedReason,
  resumesAt: iso(r.resumesAt),
  conversationId: r.conversationId,
  nextRunAt: iso(r.nextRunAt),
  lastRun: r.lastRun ?? null,
  webhook: r.trigger.type === "webhook" ? { url: `${env.publicUrl}/api/hooks/routines/${r.id}` } : null,
  scheduleText: r.triggerText ?? scheduleText(r.trigger),
  createdAt: r.createdAt.toISOString(),
});

export const toMemory = (r: Row<typeof schema.memories>): Memory => ({
  id: r.id,
  team: r.userId === TEAM_OWNER,
  scope: r.scope,
  agentId: r.agentId,
  text: r.text,
  unverified: r.unverified,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  pinned: r.pinned,
  flag: r.flag ?? null,
  flagNote: r.flagNote ?? null,
});
