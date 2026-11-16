// In-process event bus for SSE. Every published StreamEvent gets a monotonic seq and is kept in a
// ring buffer so a reconnecting client can resume from Last-Event-ID.
import { EventEmitter } from "node:events";
import type { StreamEvent } from "@innbot/shared";

export interface BusEntry {
  seq: number;
  event: StreamEvent;
}

const RING = 2000;

class Bus {
  private seq = 0;
  private ring: BusEntry[] = [];
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  get lastSeq() {
    return this.seq;
  }

  publish(event: StreamEvent) {
    const entry = { seq: ++this.seq, event };
    this.ring.push(entry);
    if (this.ring.length > RING) this.ring.shift();
    this.emitter.emit("event", entry);
  }

  /** Entries after `seq`, or null if the gap is no longer in the buffer. */
  since(seq: number): BusEntry[] | null {
    if (seq >= this.seq) return [];
    const first = this.ring[0];
    if (!first || first.seq > seq + 1) return null;
    return this.ring.filter((e) => e.seq > seq);
  }

  subscribe(fn: (e: BusEntry) => void) {
    this.emitter.on("event", fn);
    return () => this.emitter.off("event", fn);
  }
}

export const bus = new Bus();
