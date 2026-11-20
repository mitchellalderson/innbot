import { Inngest, eventType } from "inngest";
import { env } from "../env";
import { sandboxMiddleware } from "inngest/experimental";
import { createAgents } from "inngest/experimental/agents";
import { z } from "zod";
import { ApprovalAnsweredData, EV, EventActor, MessageEventData, RoutineFireData, WatchPollData, ConnectorTestData } from "@innbot/shared";
import { TenantMiddleware } from "./tenantMiddleware";

// sandboxMiddleware() adds step.sandbox, which the Lua connector driver uses (spec §3, PLAN.md).
// TenantMiddleware runs every function and step as the actor its event names (accounts, phase 1).
export const inngest = new Inngest({ id: "innbot", isDev: env.inngestDev, middleware: [TenantMiddleware, sandboxMiddleware()] });

const actor = EventActor.optional();
export const agents = createAgents(inngest);

// Typed events, wrapped from the shared contract.
export const messageSent = eventType(EV.message, { schema: MessageEventData });
export const approvalAnswered = eventType(EV.approvalAnswered, { schema: ApprovalAnsweredData });
export const secretAnswered = eventType(EV.secretAnswered, {
  schema: z.object({ actor, requestId: z.string(), status: z.enum(["set", "skipped"]) }),
});
export const routineFire = eventType(EV.routineFire, { schema: RoutineFireData });
export const watchPoll = eventType(EV.watchPoll, { schema: WatchPollData });
export const connectorTestEvent = eventType(EV.connectorTest, { schema: ConnectorTestData });
export const heartbeatEvent = eventType(EV.heartbeat, { schema: z.object({ actor, agentId: z.string(), day: z.string() }) });
export const waitCreated = eventType(EV.waitCreated, { schema: z.object({ actor, waitId: z.string() }) });
export const waitCancelled = eventType(EV.waitCancelled, { schema: z.object({ actor, waitId: z.string() }) });
export const runStop = eventType(EV.runStop, { schema: z.object({ actor, runId: z.string(), conversationId: z.string() }) });
export const outboxApproved = eventType(EV.outboxApproved, {
  schema: z.object({ actor, outboxId: z.string(), input: z.unknown() }),
});

export const fileUploaded = eventType(EV.fileUploaded, { schema: z.object({ actor, fileId: z.string() }) });

/** New topic: write the carry-over for the new sessions (§5.1). Server-internal. */
export const TOPIC_SUMMARIZE = "innbot/topic.summarize";
export const topicSummarize = eventType(TOPIC_SUMMARIZE, {
  schema: z.object({ actor, channelId: z.string(), sessionIds: z.array(z.string()) }),
});

/** Proactive help (server-internal): check a user's message for a topic change; post the away brief. */
export const TOPIC_CHECK = "innbot/topic.check";
export const topicCheck = eventType(TOPIC_CHECK, { schema: z.object({ actor, postId: z.string() }) });
export const AWAY_BRIEF = "innbot/away.brief";
export const awayBrief = eventType(AWAY_BRIEF, { schema: z.object({ actor, since: z.string(), day: z.string() }) });

/** A user's answer to a sub-agent's question (§2.5). Server-internal; ask_parent waits for it. */
export const CHILD_ANSWERED = "innbot/child.answered";
export const childAnswered = eventType(CHILD_ANSWERED, { schema: z.object({ actor, runId: z.string(), text: z.string() }) });

/** Weekly housekeeping (server-internal): tidy one person's memory; check one doc for stale sections. */
export const MEMORY_TIDY = "innbot/memory.tidy";
/** `week` is the tidy-up's period: a UTC day ("2026-11-20") since tidy-ups run nightly. */
export const memoryTidy = eventType(MEMORY_TIDY, { schema: z.object({ actor, week: z.string() }) });
/** Team memory's nightly tidy-up, run as the workspace's keeper (an admin, for their model keys). */
export const MEMORY_TIDY_TEAM = "innbot/memory.tidy-team";
export const memoryTidyTeam = eventType(MEMORY_TIDY_TEAM, { schema: z.object({ actor, week: z.string() }) });
export const DOC_REVIEW = "innbot/doc.review";
export const docReview = eventType(DOC_REVIEW, { schema: z.object({ actor, docId: z.string(), week: z.string() }) });

/** Send an event from outside a function (API routes). */
export const send = async (payload: { name: string; data: unknown; id?: string } | { name: string; data: unknown; id?: string }[]) => {
  // Typed wrappers above validate inside functions; the API validates with the shared schemas first.
  await (inngest.send as (p: unknown) => Promise<unknown>)(payload);
};
