import { Inngest, eventType } from "inngest";
import { env } from "../env";
import { sandboxMiddleware } from "inngest/experimental";
import { createAgents } from "inngest/experimental/agents";
import { z } from "zod";
import { ApprovalAnsweredData, EV, MessageEventData, RoutineFireData, WatchPollData } from "@innbot/shared";

// sandboxMiddleware() adds step.sandbox, which the Lua connector driver uses (spec §3, PLAN.md).
export const inngest = new Inngest({ id: "innbot", isDev: env.inngestDev, middleware: [sandboxMiddleware()] });
export const agents = createAgents(inngest);

// Typed events, wrapped from the shared contract.
export const messageSent = eventType(EV.message, { schema: MessageEventData });
export const approvalAnswered = eventType(EV.approvalAnswered, { schema: ApprovalAnsweredData });
export const secretAnswered = eventType(EV.secretAnswered, {
  schema: z.object({ requestId: z.string(), status: z.enum(["set", "skipped"]) }),
});
export const routineFire = eventType(EV.routineFire, { schema: RoutineFireData });
export const watchPoll = eventType(EV.watchPoll, { schema: WatchPollData });
export const waitCreated = eventType(EV.waitCreated, { schema: z.object({ waitId: z.string() }) });
export const waitCancelled = eventType(EV.waitCancelled, { schema: z.object({ waitId: z.string() }) });
export const runStop = eventType(EV.runStop, { schema: z.object({ runId: z.string(), conversationId: z.string() }) });
export const outboxApproved = eventType(EV.outboxApproved, {
  schema: z.object({ outboxId: z.string(), input: z.unknown() }),
});

export const fileUploaded = eventType(EV.fileUploaded, { schema: z.object({ fileId: z.string() }) });

/** New topic: write the carry-over for the new sessions (§5.1). Server-internal. */
export const TOPIC_SUMMARIZE = "innbot/topic.summarize";
export const topicSummarize = eventType(TOPIC_SUMMARIZE, {
  schema: z.object({ channelId: z.string(), sessionIds: z.array(z.string()) }),
});

/** Send an event from outside a function (API routes). */
export const send = async (payload: { name: string; data: unknown; id?: string } | { name: string; data: unknown; id?: string }[]) => {
  // Typed wrappers above validate inside functions; the API validates with the shared schemas first.
  await (inngest.send as (p: unknown) => Promise<unknown>)(payload);
};
