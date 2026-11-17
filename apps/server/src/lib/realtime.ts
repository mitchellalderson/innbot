// Inngest Realtime layout for live updates.
//
// One channel per workspace (`innbot:<workspace>`), with one topic per event family. Why this shape:
// - The web app needs everything at once: unread counts, the inbox badge, sidebar status and the
//   open timeline all update from events in channels the user isn't looking at. A browser
//   subscription is one WebSocket per channel, so a per-Channel or per-run design would mean many
//   sockets and resubscribing on every navigation, for no gain.
// - One channel keeps one ordered stream: the server publishes serially, so a post never overtakes
//   the phase or delta that came before it.
// - Topics split by family so a token can be scoped to less than everything (a read-only view could
//   skip `inbox`), and so the high-rate `stream` topic is easy to tell apart from durable changes.
// - The workspace id is in the name so two innbot servers sharing one Inngest environment (or one
//   Dev Server) never see each other's events.
import { realtime, staticSchema } from "inngest/realtime";
import type { StreamEvent } from "@innbot/shared";

export const LIVE_TOPICS = ["posts", "runs", "stream", "inbox", "workspace", "ping"] as const;
export type LiveTopic = (typeof LIVE_TOPICS)[number];

const topic = { schema: staticSchema<Record<string, unknown>>() };

/**
 * Accounts: one channel per (workspace, user), `innbot:<server>:<orgId>:<userId>`. In phase 1 everything a
 * user sees is theirs, so their channel carries all of it; workspace-wide changes are fanned out to
 * each member's channel. The token route only ever issues for the signed-in user's own channel.
 */
export const liveChannelName = (server: string, orgId: string, userId: string) => `innbot:${server}:${orgId}:${userId}`;

export const liveChannel = realtime.channel({
  name: (name: string) => name,
  topics: { posts: topic, runs: topic, stream: topic, inbox: topic, workspace: topic, ping: topic },
});

/** Which topic a StreamEvent goes out on. Unknown future types land in `workspace`. */
export const topicFor = (e: StreamEvent): Exclude<LiveTopic, "ping"> => {
  switch (e.type) {
    case "post.created":
    case "post.updated":
      return "posts";
    case "run.delta":
    case "run.reasoning":
      return "stream";
    case "run.phase":
    case "run.updated":
    case "toolcall.updated":
    case "batch.updated":
      return "runs";
    case "approval.updated":
    case "secret_request.updated":
    case "signin.requested":
    case "outbox.updated":
    case "wait.updated":
    case "notify":
      return "inbox";
    default:
      return "workspace";
  }
};
