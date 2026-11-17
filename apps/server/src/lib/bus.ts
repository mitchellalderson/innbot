// Live updates go out over Inngest Realtime (lib/realtime.ts). `bus.publish(event)` keeps its old
// shape so call sites don't change; it works the same inside an Inngest function and in an API route
// because it uses the client-level publish, not a step.
//
// Publishing is one HTTP request per message, so the bus queues and sends one at a time. That keeps
// events in order on the channel. Streaming text (run.delta / run.reasoning) carries the full text so
// far, so a queued one that hasn't gone out yet is replaced by the newer one for the same run. When
// the network is slower than the model, the browser gets fewer, larger steps instead of a growing
// backlog.
import type { StreamEvent } from "@innbot/shared";
import { env } from "../env";
import { inngest } from "../inngest/client";
import { liveChannel, liveChannelName, topicFor, type LiveTopic } from "./realtime";
import { maybeActor } from "./tenant";

/** The live channel of a (workspace, user). */
export type ChannelFor = (who: { orgId: string; userId: string }) => string;
const defaultChannelFor: ChannelFor = (who) => liveChannelName(env.workspaceId, who.orgId, who.userId);

export type Publisher = (channel: string, topic: LiveTopic, data: unknown) => Promise<void>;

const HEARTBEAT_MS = 15_000;
const RETRY_MS = 250;

const realtimePublisher: Publisher = async (channel, topic, data) => {
  await inngest.realtime.publish({ channel, topic, config: liveChannel.topics[topic] }, data);
};

/**
 * Who else should hear an event about a shared channel (accounts phase 2): the people in that topic
 * channel, besides the actor. Resolved inside the actor's context; services/channels.ts installs it.
 */
export type Audience = (channelId: string) => Promise<{ orgId: string; userId: string }[]>;

/** The channel an event is about, when it should reach everyone in it. Per-user events return null. */
export const sharedChannelOf = (e: StreamEvent): string | null => {
  switch (e.type) {
    case "post.created":
    case "post.updated":
      return e.post.channelId;
    case "run.delta":
    case "run.phase":
    case "run.updated":
    case "toolcall.updated":
    case "batch.updated":
      return e.channelId;
    case "approval.updated":
      // Every member sees the card; only the initiator can answer it (api/work.ts).
      return e.approval.channelId;
    default:
      // run.reasoning (never shown in topic channels), channel.updated (per user: publishChannel
      // computes it for each person), agent.updated, notify, secret requests, spend: the actor only.
      return null;
  }
};

interface Pending {
  channel: string;
  /** More channels to send the same event to (the other people in a shared channel). */
  more?: Promise<string[]>;
  topic: LiveTopic;
  data: unknown;
  /** Streaming events coalesce by this key while they wait. */
  key: string | null;
}

export class Bus {
  private queue: Pending[] = [];
  private draining = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastError = 0;

  /** Channels with a browser that asked for a token (orgId -> channels), for heartbeats and workspace fan-out. */
  private active = new Map<string, Set<string>>();

  constructor(
    private publisher: Publisher = realtimePublisher,
    private channelFor: ChannelFor = defaultChannelFor,
  ) {}

  /** Notes a channel someone subscribed to (the token route calls this). */
  activate(who: { orgId: string; userId: string }) {
    const ch = this.channelFor(who);
    const set = this.active.get(who.orgId) ?? new Set<string>();
    set.add(ch);
    this.active.set(who.orgId, set);
    return ch;
  }

  /** To every member of a workspace with a live browser: changes to workspace-shared things (connectors). */
  publishWorkspace(orgId: string, event: StreamEvent) {
    for (const channel of this.active.get(orgId) ?? []) this.enqueue(channel, event);
  }

  /** To every live channel (server hello). */
  broadcast(event: StreamEvent) {
    for (const set of this.active.values()) for (const channel of set) this.enqueue(channel, event);
  }

  private audience: Audience | null = null;

  /** Installs who-else-is-in-a-channel (services/channels.ts). */
  setAudience(a: Audience | null) {
    this.audience = a;
  }

  /** To one person's channel in a workspace, whoever is acting (notifications, per-user channel state). */
  publishTo(who: { orgId: string; userId: string }, event: StreamEvent) {
    this.enqueue(this.channelFor(who), event);
  }

  /** Swap the publisher (tests). */
  setPublisher(p: Publisher) {
    this.publisher = p;
  }

  /**
   * To the channel of the user the current request or run acts for. Outside any actor (a scheduler),
   * there is no one to tell: the event is dropped and the browser catches up on its next bootstrap.
   */
  publish(event: StreamEvent) {
    const who = maybeActor();
    if (!who) return;
    const own = this.channelFor(who);
    const shared = this.audience ? sharedChannelOf(event) : null;
    const more = shared
      ? this.audience!(shared)
          .then((people) => people.map((p) => this.channelFor(p)).filter((c) => c !== own))
          .catch(() => [] as string[])
      : undefined;
    this.enqueue(own, event, more);
  }

  private enqueue(channel: string, event: StreamEvent, more?: Promise<string[]>) {
    const key = event.type === "run.delta" || event.type === "run.reasoning" ? `${channel}:${event.type}:${event.runId}` : null;
    if (key) {
      const waiting = this.queue.find((p) => p.key === key);
      if (waiting) {
        waiting.data = event;
        return;
      }
    }
    this.queue.push({ channel, topic: topicFor(event), data: event, key, ...(more ? { more } : {}) });
    void this.drain();
  }

  /** Resolves once everything queued so far has been sent (or dropped). */
  async flush() {
    while (this.queue.length || this.draining) await new Promise((r) => setTimeout(r, 10));
  }

  /** A ping on the `ping` topic every 15s, so a browser can tell a quiet connection from a dead one. */
  startHeartbeat(ms = HEARTBEAT_MS) {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      for (const set of this.active.values()) for (const channel of set) this.queue.push({ channel, topic: "ping", data: { at: Date.now() }, key: null });
      void this.drain();
    }, ms);
    this.heartbeat.unref?.();
  }

  stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const next = this.queue.shift()!;
        await this.send(next);
      }
    } finally {
      this.draining = false;
    }
  }

  private async send(p: Pending) {
    await this.sendOne(p.channel, p);
    // Awaited in queue order, so a shared channel's events reach every member in the order they happened.
    for (const ch of p.more ? await p.more : []) await this.sendOne(ch, p);
  }

  private async sendOne(channel: string, p: Pending) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.publisher(channel, p.topic, p.data);
        return;
      } catch (err) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, RETRY_MS));
          continue;
        }
        // Dropped. A browser that missed it catches up on its next re-bootstrap. Log at most every
        // 10s so a Dev Server that's down doesn't flood the console.
        if (Date.now() - this.lastError > 10_000) {
          this.lastError = Date.now();
          console.warn(`[live] publish failed (${p.topic}):`, (err as Error).message);
        }
      }
    }
  }
}

export const bus = new Bus();
