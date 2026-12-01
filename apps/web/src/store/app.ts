// The app's only store. Everything here is a cache of server state plus a few view flags; it can
// be dropped and rebuilt from /bootstrap + timelines at any moment (spec §6.4).
import { create } from "zustand";
import type {
  AgentSummary,
  Approval,
  Channel,
  OutboxItem,
  Post,
  PostAttachment,
  Routine,
  Run,
  RunPhase,
  SecretRequest,
  StreamEvent,
  SubagentBatch,
  TaskItem,
  Wait,
  WorkCard,
} from "@innbot/shared";
import type { RouteRes } from "../lib/api";
import { api } from "../lib/api";
import { retryTransient } from "../lib/retry";
import type { ConnState } from "../lib/api";
import { docUpdated } from "./docs";

export type Bootstrap = RouteRes<"bootstrap">;

export type Timeline = {
  posts: Post[];
  workCards: WorkCard[];
  batches: SubagentBatch[];
  approvals: Approval[];
  secretRequests: SecretRequest[];
  outbox: OutboxItem[];
  waits: Wait[];
  activeRuns: Run[];
  hasMore: boolean;
  loadedAt: number;
};

export type LivePhase = {
  runId: string;
  channelId: string;
  agentId: string;
  phase: RunPhase;
  detail: string | null;
  startedAt: string;
};

export type Streaming = { runId: string; channelId: string; text: string; reasoning: string; startedAt: number };

/** A message the user sent that is not yet confirmed (or failed). */
export type PendingSend = {
  clientId: string;
  channelId: string;
  text: string;
  /** Files sent with it (already uploaded), shown as chips and resent on Retry. */
  files?: Extract<PostAttachment, { type: "file" }>[];
  status: "sending" | "failed";
  at: string;
};

export type SignIn = { id: string; service: string; url: string; waiting: number };

type State = {
  conn: ConnState;
  transportKind: "server" | "mock";
  /** Bootstrap keeps failing: the app says so and keeps retrying (never falls back to demo data). */
  bootFailing: boolean;
  boot: Bootstrap | null;
  versionMismatch: string | null;
  agents: Record<string, AgentSummary>;
  agentOrder: string[];
  channels: Record<string, Channel>;
  timelines: Record<string, Timeline>;
  phases: Record<string, LivePhase>;
  streams: Record<string, Streaming>;
  /** Reasoning text seen live, kept for "Thought for Ns" after the stream is replaced. Per device, per session. */
  reasoning: Record<string, string>;
  pending: PendingSend[];
  routines: Record<string, Routine>;
  tasks: TaskItem[] | null;
  signIns: SignIn[];
  /** Channel ids the user is looking at (for notifications). */
  viewingChannelId: string | null;
  lastSeq: number;
};

export const useApp = create<State>(() => ({
  conn: "connecting",
  transportKind: "server",
  bootFailing: false,
  boot: null,
  versionMismatch: null,
  agents: {},
  agentOrder: [],
  channels: {},
  timelines: {},
  phases: {},
  streams: {},
  reasoning: {},
  pending: [],
  routines: {},
  tasks: null,
  signIns: [],
  viewingChannelId: null,
  lastSeq: 0,
}));

const set = useApp.setState;
const get = useApp.getState;

const TERMINAL: Run["status"][] = ["completed", "failed", "stopped", "interrupted"];

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

function patchTimeline(channelId: string, fn: (t: Timeline) => Timeline) {
  const t = get().timelines[channelId];
  if (!t) return;
  set({ timelines: { ...get().timelines, [channelId]: fn(t) } });
}

/** Find which loaded timeline holds a conversation (waits only carry a conversationId). */
function channelForConversation(conversationId: string): string | null {
  for (const [cid, t] of Object.entries(get().timelines)) {
    if (t.posts.some((p) => p.conversationId === conversationId)) return cid;
    if (t.approvals.some((a) => a.conversationId === conversationId)) return cid;
    if (t.waits.some((w) => w.conversationId === conversationId)) return cid;
  }
  return null;
}

// ---- Loading -------------------------------------------------------------------------------

export async function loadBootstrap() {
  const boot = await api.bootstrap();
  const agents: Record<string, AgentSummary> = {};
  for (const a of boot.agents) agents[a.id] = a;
  const channels: Record<string, Channel> = {};
  for (const c of boot.channels) channels[c.id] = c;
  set({
    boot,
    agents,
    agentOrder: boot.agents.map((a) => a.id),
    channels,
  });
  return boot;
}

export async function loadTimeline(channelId: string) {
  const t = await api.timeline({ params: { id: channelId }, query: { limit: 50 } });
  set({ timelines: { ...get().timelines, [channelId]: { ...t, loadedAt: Date.now() } } });
  // Re-check busy state: any live phase or stream for a run that is no longer active is stale.
  const active = new Set(t.activeRuns.map((r) => r.id));
  const phases = { ...get().phases };
  const streams = { ...get().streams };
  for (const [runId, p] of Object.entries(phases)) if (p.channelId === channelId && !active.has(runId)) delete phases[runId];
  for (const [runId, s] of Object.entries(streams)) if (s.channelId === channelId && !active.has(runId)) delete streams[runId];
  for (const r of t.activeRuns) {
    if (!phases[r.id] && r.phase !== "idle") {
      phases[r.id] = { runId: r.id, channelId, agentId: r.agentId, phase: r.phase, detail: r.phaseDetail, startedAt: r.startedAt };
    }
  }
  set({ phases, streams });
  return t;
}

export async function loadOlder(channelId: string) {
  const t = get().timelines[channelId];
  const first = t?.posts[0];
  if (!t || !first || !t.hasMore) return;
  const older = await api.timeline({ params: { id: channelId }, query: { before: first.id, limit: 50 } });
  patchTimeline(channelId, (cur) => ({
    ...cur,
    posts: [...older.posts.filter((p) => !cur.posts.some((c) => c.id === p.id)), ...cur.posts],
    workCards: [...older.workCards.filter((w) => !cur.workCards.some((c) => c.id === w.id)), ...cur.workCards],
    batches: [...older.batches.filter((b) => !cur.batches.some((c) => c.id === b.id)), ...cur.batches],
    approvals: [...older.approvals.filter((b) => !cur.approvals.some((c) => c.id === b.id)), ...cur.approvals],
    secretRequests: [...older.secretRequests.filter((b) => !cur.secretRequests.some((c) => c.id === b.id)), ...cur.secretRequests],
    hasMore: older.hasMore,
  }));
}

export async function refreshAll() {
  await loadBootstrap();
  // Re-check every busy state after a reconnect (spec §9 lesson).
  const ids = Object.keys(get().timelines);
  set({ timelines: Object.fromEntries(Object.entries(get().timelines).filter(([id]) => id === get().viewingChannelId)) });
  const viewing = get().viewingChannelId;
  if (viewing) await loadTimeline(viewing).catch(() => undefined);
  void ids;
  if (get().tasks) set({ tasks: await api.tasks() });
}

// ---- Routines cache --------------------------------------------------------------------------

export async function loadRoutines(query?: { agentId?: string; channelId?: string }) {
  const list = await api.listRoutines({ query });
  set({ routines: { ...get().routines, ...Object.fromEntries(list.map((r) => [r.id, r])) } });
  return list;
}

export function putRoutine(r: Routine) {
  set({ routines: { ...get().routines, [r.id]: r } });
}

export function removeRoutine(id: string) {
  const next = { ...get().routines };
  delete next[id];
  set({ routines: next });
}

export async function loadTasks() {
  const items = await api.tasks();
  set({ tasks: items });
  return items;
}

// ---- Sending -------------------------------------------------------------------------------

export async function sendMessage(channelId: string, text: string, clientId: string = crypto.randomUUID(), files?: PendingSend["files"]) {
  const at = new Date().toISOString();
  set({
    pending: [...get().pending.filter((p) => p.clientId !== clientId), { clientId, channelId, text, files, status: "sending", at }],
  });
  try {
    const fileIds = files?.length ? files.map((f) => f.fileId) : undefined;
    // Sends are idempotent by clientId, so a deploy or a dropped connection is retried for a minute.
    const res = await retryTransient(() => api.sendMessage({ params: { id: channelId }, body: { text, clientId, fileIds } }));
    applyPost(res.post);
    set({ pending: get().pending.filter((p) => p.clientId !== clientId) });
    return res;
  } catch (e) {
    set({ pending: get().pending.map((p) => (p.clientId === clientId ? { ...p, status: "failed" } : p)) });
    throw e;
  }
}

export function dropPending(clientId: string) {
  set({ pending: get().pending.filter((p) => p.clientId !== clientId) });
}

// ---- Event reducer ---------------------------------------------------------------------------

function applyPost(post: Post) {
  patchTimeline(post.channelId, (t) => ({ ...t, posts: upsert(t.posts, post) }));
  if (post.runId && (post.kind === "agent" || post.kind === "routine" || post.kind === "subagent")) {
    const streams = { ...get().streams };
    const s = streams[post.runId];
    // Only the final reply replaces the stream; an interim post (e.g. "I asked three agents") arrives
    // before any reply text has streamed.
    if (s && s.text) {
      delete streams[post.runId];
      set({ streams, reasoning: s.reasoning ? { ...get().reasoning, [post.runId]: s.reasoning } : get().reasoning });
    }
  }
}

const STREAM_GRACE_MS = 10_000;

function setRun(run: Run, channelId: string) {
  const terminal = TERMINAL.includes(run.status);
  patchTimeline(channelId, (t) => ({
    ...t,
    activeRuns: terminal ? t.activeRuns.filter((r) => r.id !== run.id) : upsert(t.activeRuns, run),
    workCards: terminal
      ? t.workCards.map((w) => (w.runId === run.id && !w.endedAt ? { ...w, endedAt: run.endedAt ?? new Date().toISOString() } : w))
      : t.workCards,
  }));
  if (terminal) {
    const phases = { ...get().phases };
    delete phases[run.id];
    const streams = { ...get().streams };
    // A stream with reply text stays until post.created replaces it (the post can arrive just after
    // the run ends). One with no text (reasoning only, or a reply that posted nothing) has nothing
    // to wait for, and a stream whose post never comes is dropped after a grace period.
    const s = streams[run.id];
    if (run.status !== "completed" || !s?.text) delete streams[run.id];
    else
      setTimeout(() => {
        const now = { ...get().streams };
        if (!now[run.id]) return;
        delete now[run.id];
        set({ streams: now });
      }, STREAM_GRACE_MS);
    set({ phases, streams });
  }
}

export function applyEvent(e: StreamEvent) {
  switch (e.type) {
    case "hello": {
      const boot = get().boot;
      if (boot && boot.serverVersion !== e.serverVersion) set({ versionMismatch: e.serverVersion });
      set({ lastSeq: e.seq });
      return;
    }
    case "post.created":
    case "post.updated":
      applyPost(e.post);
      return;
    case "run.delta":
    case "run.reasoning": {
      const cur = get().streams[e.runId] ?? { runId: e.runId, channelId: e.channelId, text: "", reasoning: "", startedAt: Date.now() };
      // Each event carries the full text so far for the current model call, so a later turn or a
      // fallback model replaces what was there.
      const next = e.type === "run.delta" ? { ...cur, text: e.text } : { ...cur, reasoning: e.text };
      set({ streams: { ...get().streams, [e.runId]: next } });
      return;
    }
    case "run.phase": {
      const phases = { ...get().phases };
      if (e.phase === "idle") delete phases[e.runId];
      else phases[e.runId] = { runId: e.runId, channelId: e.channelId, agentId: e.agentId, phase: e.phase, detail: e.detail, startedAt: e.startedAt };
      set({ phases });
      return;
    }
    case "run.updated":
      setRun(e.run, e.channelId);
      return;
    case "toolcall.updated":
      patchTimeline(e.channelId, (t) => {
        const card = t.workCards.find((w) => w.id === e.workCardId);
        if (card) {
          return { ...t, workCards: upsert(t.workCards, { ...card, calls: upsert(card.calls, e.call) }) };
        }
        const last = t.posts[t.posts.length - 1];
        const fresh: WorkCard = {
          id: e.workCardId,
          runId: e.call.runId,
          channelId: e.channelId,
          afterPostId: last?.id ?? null,
          calls: [e.call],
          startedAt: e.call.startedAt,
          endedAt: null,
        };
        return { ...t, workCards: [...t.workCards, fresh] };
      });
      return;
    case "batch.updated":
      patchTimeline(e.channelId, (t) => ({ ...t, batches: upsert(t.batches, e.batch) }));
      return;
    case "approval.updated":
      patchTimeline(e.approval.channelId, (t) => ({ ...t, approvals: upsert(t.approvals, e.approval) }));
      return;
    case "secret_request.updated":
      patchTimeline(e.request.channelId, (t) => ({ ...t, secretRequests: upsert(t.secretRequests, e.request) }));
      return;
    case "outbox.updated":
      patchTimeline(e.item.channelId, (t) => ({ ...t, outbox: upsert(t.outbox, e.item) }));
      return;
    case "wait.updated": {
      const cid = channelForConversation(e.wait.conversationId);
      if (cid) patchTimeline(cid, (t) => ({ ...t, waits: upsert(t.waits, e.wait) }));
      return;
    }
    case "signin.requested": {
      const rest = get().signIns.filter((s) => s.id !== e.id);
      set({ signIns: [...rest, { id: e.id, service: e.service, url: e.url, waiting: e.waiting }] });
      return;
    }
    case "channel.updated": {
      set({ channels: { ...get().channels, [e.channel.id]: e.channel } });
      recount();
      return;
    }
    case "agent.updated": {
      const order = get().agentOrder.includes(e.agent.id) ? get().agentOrder : [...get().agentOrder, e.agent.id];
      set({ agents: { ...get().agents, [e.agent.id]: e.agent }, agentOrder: order });
      recount();
      return;
    }
    case "routine.updated":
      set({ routines: { ...get().routines, [e.routine.id]: e.routine } });
      return;
    case "tasks.changed":
      set({ tasks: e.items });
      return;
    case "doc.updated":
      docUpdated(e.doc);
      return;
    case "notify":
      notify(e);
      return;
    case "spend.updated": {
      const boot = get().boot;
      if (boot) set({ boot: { ...boot, spendToday: { usd: e.usd, capUsd: e.capUsd } } });
      return;
    }
  }
}

/** Keep Home's waiting total and the fleet line in step with per-agent updates. */
function recount() {
  const boot = get().boot;
  if (!boot) return;
  const agents = Object.values(get().agents).filter((a) => !a.archived);
  const channels = Object.values(get().channels);
  const waitingTotal =
    agents.reduce((n, a) => n + a.waitingCount, 0) + channels.filter((c) => c.kind === "topic").reduce((n, c) => n + c.waitingCount, 0);
  set({
    boot: {
      ...boot,
      waitingTotal,
      fleet: {
        needsYou: agents.filter((a) => a.status === "needs_you").length,
        working: agents.filter((a) => a.status === "working").length,
      },
    },
  });
}

// ---- Notifications (§10.4) -------------------------------------------------------------------

type Notify = Extract<StreamEvent, { type: "notify" }>;
const notifyListeners = new Set<(e: Notify) => void>();
export function onNotify(fn: (e: Notify) => void) {
  notifyListeners.add(fn);
  return () => {
    notifyListeners.delete(fn);
  };
}

function notify(e: Notify) {
  for (const l of notifyListeners) l(e);
  const elsewhere = e.channelId !== get().viewingChannelId;
  if (typeof Notification === "undefined") return;
  if (document.hasFocus() && !elsewhere) return;
  if (Notification.permission !== "granted") return;
  const n = new Notification(e.title, { body: e.body, tag: e.refId ?? undefined });
  n.onclick = () => {
    window.focus();
    if (e.channelId) location.hash = `#/c/${e.channelId}`;
    n.close();
  };
}
