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
import { liveChannel, topicFor, type LiveTopic } from "./realtime";

export type Publisher = (channel: string, topic: LiveTopic, data: unknown) => Promise<void>;

const HEARTBEAT_MS = 15_000;
const RETRY_MS = 250;

const realtimePublisher: Publisher = async (channel, topic, data) => {
  await inngest.realtime.publish({ channel, topic, config: liveChannel.topics[topic] }, data);
};

interface Pending {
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

  constructor(
    private publisher: Publisher = realtimePublisher,
    private channel = () => liveChannel(env.workspaceId).name,
  ) {}

  /** Swap the publisher (tests). */
  setPublisher(p: Publisher) {
    this.publisher = p;
  }

  publish(event: StreamEvent) {
    const key = event.type === "run.delta" || event.type === "run.reasoning" ? `${event.type}:${event.runId}` : null;
    if (key) {
      const waiting = this.queue.find((p) => p.key === key);
      if (waiting) {
        waiting.data = event;
        return;
      }
    }
    this.queue.push({ topic: topicFor(event), data: event, key });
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
      this.queue.push({ topic: "ping", data: { at: Date.now() }, key: null });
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
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.publisher(this.channel(), p.topic, p.data);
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
