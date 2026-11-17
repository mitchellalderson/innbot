// Live events go out over Inngest Realtime: one channel per workspace, a topic per event family
// (apps/server/src/lib/realtime.ts). Each message's data is a StreamEvent. There is no replay: on
// every reconnect the client re-calls /bootstrap and re-checks every busy state (§9 lesson: a lost
// "finished" signal must never leave a spinner). `hello` is made by the client transport from the
// token response; its `seq` is always 0 now.
import { z } from "zod";
import {
  AgentSummary,
  Approval,
  Channel,
  Doc,
  OutboxItem,
  Post,
  Routine,
  Run,
  RunPhase,
  SecretRequest,
  SubagentBatch,
  TaskItem,
  ToolCall,
  Wait,
} from "./domain";

export const StreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), serverVersion: z.string(), seq: z.number() }),
  z.object({ type: z.literal("post.created"), post: Post }),
  z.object({ type: z.literal("post.updated"), post: Post }),
  /**
   * Streaming reply text for a run; replaced by the stored post on post.created. `text` is the full
   * text so far of the current model call, not a chunk, so each event replaces the last (as does
   * run.reasoning).
   */
  z.object({ type: z.literal("run.delta"), runId: z.string(), channelId: z.string(), text: z.string() }),
  z.object({ type: z.literal("run.reasoning"), runId: z.string(), channelId: z.string(), text: z.string() }),
  z.object({
    type: z.literal("run.phase"),
    runId: z.string(),
    channelId: z.string(),
    agentId: z.string(),
    phase: RunPhase,
    detail: z.string().nullable(),
    startedAt: z.string(),
  }),
  z.object({ type: z.literal("run.updated"), run: Run, channelId: z.string() }),
  z.object({ type: z.literal("toolcall.updated"), call: ToolCall, channelId: z.string(), workCardId: z.string() }),
  z.object({ type: z.literal("batch.updated"), batch: SubagentBatch, channelId: z.string() }),
  z.object({ type: z.literal("approval.updated"), approval: Approval }),
  z.object({ type: z.literal("secret_request.updated"), request: SecretRequest }),
  z.object({ type: z.literal("signin.requested"), id: z.string(), service: z.string(), url: z.string(), waiting: z.number() }),
  z.object({ type: z.literal("outbox.updated"), item: OutboxItem }),
  z.object({ type: z.literal("wait.updated"), wait: Wait }),
  z.object({ type: z.literal("channel.updated"), channel: Channel }),
  z.object({ type: z.literal("agent.updated"), agent: AgentSummary }),
  z.object({ type: z.literal("routine.updated"), routine: Routine }),
  z.object({ type: z.literal("tasks.changed"), items: z.array(TaskItem) }),
  z.object({ type: z.literal("doc.updated"), doc: Doc }),
  z.object({
    type: z.literal("notify"),
    kind: z.enum(["run_finished", "approval", "secret", "signin", "routine", "mention"]),
    title: z.string(),
    body: z.string(),
    channelId: z.string().nullable(),
    refId: z.string().nullable(),
  }),
  z.object({ type: z.literal("spend.updated"), usd: z.number(), capUsd: z.number().nullable() }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;
export type StreamEventType = StreamEvent["type"];
