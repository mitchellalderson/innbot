// Inngest event names and payloads used between the API, the agent functions and routines.
// The server wraps these with eventType() from "inngest". Kept here so every package agrees.
import { z } from "zod";

export const EV = {
  /** A message for an agent in a conversation. Triggers/joins the `worker` agent's thread (key = conversationId). */
  message: "innbot/message.sent",
  approvalAnswered: "innbot/approval.answered",
  secretAnswered: "innbot/secret.answered",
  routineFire: "innbot/routine.fire",
  waitCreated: "innbot/wait.created",
  waitCancelled: "innbot/wait.cancelled",
  runStop: "innbot/run.stop",
  outboxApproved: "innbot/outbox.approved",
  /** A file was uploaded: extract its text (server-internal). */
  fileUploaded: "innbot/file.uploaded",
  /** Added: poll one routine's connector watch (server-internal). */
  watchPoll: "innbot/watch.poll",
  /** Added: run a connector test in an Inngest Sandbox (the Test button on Cloud; server-internal). */
  connectorTest: "innbot/connector.test",
  /** Added: a connector OAuth sign-in finished (the callback ran). `state` names the sign-in. */
  connectorOAuthDone: "innbot/connector.oauth.done",
  /** Added: one agent's daily heartbeat check (server-internal). Event id and idempotency: agentId:day. */
  heartbeat: "innbot/agent.heartbeat",
} as const;

/**
 * Added (accounts): who a run acts for. Set by the server from the request or the parent run, never by a
 * client. Child runs, delegates, wakes and routine fires copy it. Optional only so events sent before
 * accounts still parse; the server treats a missing actor as the pre-accounts local owner.
 */
export const EventActor = z.object({
  orgId: z.string(),
  initiatorUserId: z.string(),
  role: z.enum(["owner", "admin", "member"]).optional(),
});
export type EventActor = z.infer<typeof EventActor>;

export const MessageEventData = z.object({
  actor: EventActor.optional(),
  conversationId: z.string(),
  agentId: z.string(),
  configVersion: z.number().int(),
  channelId: z.string(),
  runId: z.string(), // our run row, created by the API before sending
  text: z.string(),
  postId: z.string().nullable(),
  from: z.enum(["user", "agent", "routine", "system", "wait"]),
  fromAgentId: z.string().nullable(),
  tainted: z.boolean(),
  hops: z.number().int(), // agent-to-agent hops from the user's message (max 2)
  // Set when started as a sub-agent or delegate; reach only narrows (§1 rule 5).
  parent: z
    .object({
      runId: z.string(),
      agentId: z.string(),
      autonomyCeiling: z.string(),
      toolAllowlist: z.array(z.string()).nullable(),
      readOnly: z.boolean(),
      mayPost: z.boolean(),
      stepLimit: z.number().int(),
      tokenBudget: z.number().int(),
    })
    .nullable(),
  routineId: z.string().nullable(),
  /**
   * Set when an agent was asked from another agent's DM or Home: it works in its own DM, and its
   * answer comes back there as a "Message from …" card. `agentId` is the agent to wake with the
   * answer (the one that asked), or null when the user asked.
   */
  replyTo: z.object({ channelId: z.string(), agentId: z.string().nullable() }).optional(),
  /** Files sent with the message: references only, never bytes (threads are capped at ~4MB). */
  files: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        mime: z.string(),
        size: z.number().int(),
        kind: z.string(),
        /** PDFs: page count, when known at send time (additive). */
        pages: z.number().int().nullable().optional(),
        /** Sent to the model natively (image or small PDF parts), decided at send time (additive). */
        native: z.boolean().optional(),
      }),
    )
    .optional(),
});
export type MessageEventData = z.infer<typeof MessageEventData>;

export const ApprovalAnsweredData = z.object({
  actor: EventActor.optional(),
  approvalId: z.string(),
  decision: z.enum(["approve", "deny"]),
  scope: z.string().nullable(),
  note: z.string().nullable(),
});

export const RoutineFireData = z.object({
  actor: EventActor.optional(),
  routineId: z.string(),
  slot: z.string(), // ISO minute; idempotency key routineId:slot
  manual: z.boolean(),
  /** Added: new events from a connector watch (untrusted). At most ~20; the rest are counted in moreEvents. */
  events: z.array(z.object({ id: z.string(), title: z.string(), data: z.unknown() })).optional(),
  moreEvents: z.number().int().optional(),
});

/** Added: poll a routine's watch. `slot` makes the poll idempotent (routineId:slot). */
export const WatchPollData = z.object({ actor: EventActor.optional(), routineId: z.string(), slot: z.string() });

/** Added: one connector test. `testRunId` is the row the API waits on. */
export const ConnectorTestData = z.object({
  actor: EventActor.optional(),
  testRunId: z.string(),
  packageId: z.string(),
  hash: z.string(),
  tool: z.string(),
  input: z.unknown(),
  account: z.string().optional(),
});
