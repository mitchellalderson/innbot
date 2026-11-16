// CONTRACT GAPS — things the web app needs that `@innbot/shared` does not (yet) define.
// Everything here is additive. The mock implements these routes; against the real server the UI
// treats a 404 as "feature not offered" and hides the section (spec §6.10).
// Proposed for packages/shared once the backend agrees.
import { z } from "zod";
import { Post, Run, WorkCard, SubagentBatch, Approval, SecretRequest } from "@innbot/shared";

/** Details for a `channel_suggestion` attachment (only its id is in the contract). */
export const ChannelSuggestion = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  reason: z.string(),
  movable: z.array(z.object({ id: z.string(), label: z.string() })), // conversation ids that could move
  status: z.enum(["pending", "accepted", "dismissed"]),
});
export type ChannelSuggestion = z.infer<typeof ChannelSuggestion>;

/** Read-only view of one conversation (a child run, a routine's private chat). */
export const ConversationView = z.object({
  conversationId: z.string(),
  title: z.string(),
  agentId: z.string(),
  posts: z.array(Post),
  workCards: z.array(WorkCard),
  batches: z.array(SubagentBatch),
  approvals: z.array(Approval),
  secretRequests: z.array(SecretRequest),
  activeRunId: z.string().nullable(),
});
export type ConversationView = z.infer<typeof ConversationView>;

export const RunListItem = Run.extend({ title: z.string(), channelId: z.string() });
export type RunListItem = z.infer<typeof RunListItem>;

export const gapRoutes = {
  /** GET /channel-suggestions/:id */
  getSuggestion: { method: "GET", path: "/channel-suggestions/:id", res: ChannelSuggestion },
  /** GET /conversations/:id — open a child's conversation from a fan-out line (§9). */
  getConversation: { method: "GET", path: "/conversations/:id", res: ConversationView },
  /** GET /runs?agentId= — "All runs" in the agent side panel (§13). */
  listRuns: { method: "GET", path: "/runs", res: z.array(RunListItem) },
  /** POST /signins/:id — dismiss an app-wide sign-in card once handled (§10.3). */
  answerSignIn: { method: "POST", path: "/signins/:id", res: z.object({ ok: z.boolean() }) },
} as const;

/*
 * Other gaps (no new route, handled in the client):
 * - Wait has no channelId; the client finds the channel through conversationId.
 * - No workcard.updated event; a card ends when its run reaches a terminal status.
 * - run.delta / run.reasoning are treated as incremental chunks (appended), not full text.
 * - Session divider posts: first line of `text` is the reason, the rest is the carried summary.
 * - Approval batching for read-only requests is derived client-side (same runId, effect "read").
 * - No theme setting in Settings; theme is a per-device preference in localStorage.
 */
