// In-browser implementation of the route table and the SSE stream, seeded with the marketing
// team. It simulates runs with phases, streaming deltas, work cards, a fan-out, approvals,
// secret requests and routine results so every screen can be shown without the backend.
import {
  routes,
  type Agent,
  type AgentSummary,
  type Approval,
  type Channel,
  type ConnectorPackage,
  type OutboxItem,
  type Post,
  type Routine,
  type Run,
  type StreamEvent,
  type SubagentBatch,
  type TaskItem,
  type ToolCall,
  type Effect,
  type FileRef,
  FILE_LIMITS,
} from "@innbot/shared";
import { guessKind } from "../lib/fileChips";
import { gapRoutes, type ConversationView, type RunListItem } from "../contract-gaps";
import { ApiError, type Transport } from "../lib/api";
import { cronToWords, nextRuns, whenWords } from "../lib/cron";
import { call as mkCall, conv, mkId, post as mkPost, run as mkRun, seed, type DB } from "./seed";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

type Handler = (p: Record<string, string>, body: any, q: URLSearchParams) => unknown;

class Stopped extends Error {}

export class MockServer {
  db: DB = seed();
  seq = 0;
  listeners = new Set<(e: StreamEvent) => void>();
  approvalWaiters = new Map<string, (a: Approval) => void>();
  secretWaiters = new Map<string, () => void>();
  stopped = new Set<string>();
  online = true;
  /** Uploaded files: bytes stay in the browser as object URLs. */
  files = new Map<string, { ref: FileRef; url: string; text: string | null }>();
  failedOnce = new Set<string>();

  constructor() {
    // Scout's seeded live run finishes on its own after a while.
    setTimeout(() => void this.finishScoutLive(), 25_000);
    setInterval(() => {
      const r = this.db.runs.find((x) => x.id === "run_scout_live" && x.status === "running");
      if (r) this.emit({ type: "run.phase", runId: r.id, channelId: this.agent(r.agentId).dmChannelId, agentId: r.agentId, phase: "tool", detail: "Running reddit_search", startedAt: r.startedAt });
    }, 8_000);
  }

  // ---- files -------------------------------------------------------------------------------

  /** Stands in for POST /api/files. A name with "fail" fails its first try, to show Retry. */
  async uploadFile(file: File, opts: { onProgress: (f: number) => void; signal: AbortSignal }): Promise<FileRef> {
    if (file.size > FILE_LIMITS.maxFileBytes) throw new ApiError(413, "too_large", "Too large. 25 MB max.");
    const steps = 8 + Math.min(24, Math.round(file.size / (256 * 1024)));
    for (let i = 1; i <= steps; i++) {
      await sleep(70);
      if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (!this.online) throw new ApiError(0, "offline", "Couldn't upload.");
      if (/fail/i.test(file.name) && !this.failedOnce.has(file.name) && i === Math.ceil(steps / 2)) {
        this.failedOnce.add(file.name);
        throw new ApiError(0, "network", "Couldn't upload.");
      }
      opts.onProgress(i / steps);
    }
    const kind = guessKind(file.name, file.type);
    const textual = kind === "text" || kind === "sheet";
    const text = textual ? await file.text() : kind === "image" || kind === "other" ? null : `Text extracted from ${file.name}.\n\n(The mock does not read ${kind === "pdf" ? "PDFs" : "documents"}.)`;
    const ref: FileRef = {
      id: mkId("file"), name: file.name, mime: file.type || "application/octet-stream", size: file.size, kind,
      status: kind === "image" || kind === "other" ? "ready" : "processing", error: null,
      pages: kind === "pdf" ? 1 : null, textChars: text?.length ?? null, origin: "user", trusted: false, createdAt: nowIso(),
    };
    this.files.set(ref.id, { ref, url: URL.createObjectURL(file), text });
    if (ref.status === "processing") setTimeout(() => { ref.status = /unreadable/i.test(file.name) ? "failed" : "ready"; if (ref.status === "failed") ref.error = "Couldn't read this file."; }, 2500);
    return structuredClone(ref);
  }

  fileUrl(id: string): string {
    return this.files.get(id)?.url ?? "about:blank";
  }

  file(id: string) {
    const f = this.files.get(id);
    if (!f) throw new ApiError(404, "not_found", "File not found");
    return f;
  }

  // ---- plumbing ----------------------------------------------------------------------------

  emit(e: StreamEvent) {
    this.seq++;
    if (!this.online) return;
    for (const l of this.listeners) l(e);
  }

  agent(id: string): Agent {
    const a = this.db.agents.find((x) => x.id === id);
    if (!a) throw new ApiError(404, "not_found", "Agent not found");
    return a;
  }
  channel(id: string): Channel {
    const c = this.db.channels.find((x) => x.id === id);
    if (!c) throw new ApiError(404, "not_found", "Channel not found");
    return c;
  }

  summary(a: Agent): AgentSummary {
    const st = this.db.status[a.id] ?? { status: "idle", unread: false };
    const waitingCount =
      this.db.approvals.filter((x) => x.askingAgentId === a.id && x.status === "pending").length +
      this.db.secretRequests.filter((x) => x.agentId === a.id && x.status === "pending").length;
    return {
      id: a.id, slug: a.slug, name: a.name, avatar: a.avatar, isDefault: a.isDefault, archived: a.archived, dmChannelId: a.dmChannelId,
      status: a.archived ? "archived" : waitingCount > 0 ? "needs_you" : st.status === "needs_you" ? "idle" : st.status,
      waitingCount, unread: st.unread,
    };
  }

  channelView(c: Channel): Channel {
    const waitingCount =
      this.db.approvals.filter((x) => x.channelId === c.id && x.status === "pending").length +
      this.db.secretRequests.filter((x) => x.channelId === c.id && x.status === "pending").length +
      this.db.suggestions.filter((s) => s.status === "pending" && this.db.posts.some((p) => p.channelId === c.id && p.attachments.some((at) => at.type === "channel_suggestion" && at.suggestionId === s.id))).length;
    const working = this.db.runs.some((r) => !["completed", "failed", "stopped", "interrupted"].includes(r.status) && r.status !== "waiting_approval" && this.runChannel(r) === c.id);
    return { ...c, waitingCount, working, routineCount: this.db.routines.filter((r) => r.postToChannelId === c.id).length };
  }

  runChannel(r: Run): string {
    const wc = this.db.workCards.find((w) => w.runId === r.id);
    if (wc) return wc.channelId;
    const p = this.db.posts.find((x) => x.runId === r.id);
    if (p) return p.channelId;
    const cid = r.conversationId;
    const cut = cid.lastIndexOf("_ag_");
    if (cid.startsWith("conv_ch_") && cut > 5) return cid.slice(5, cut);
    return this.agent(r.agentId).dmChannelId;
  }

  pushAgent(id: string) {
    this.emit({ type: "agent.updated", agent: this.summary(this.agent(id)) });
  }
  pushChannel(id: string) {
    this.emit({ type: "channel.updated", channel: this.channelView(this.channel(id)) });
  }
  setStatus(agentId: string, status: DB["status"][string]["status"], unread?: boolean) {
    const cur = this.db.status[agentId] ?? { status: "idle", unread: false };
    this.db.status[agentId] = { status, unread: unread ?? cur.unread };
    this.pushAgent(agentId);
  }

  addPost(p: Partial<Post> & Pick<Post, "channelId" | "kind" | "text">) {
    const full = mkPost({ createdAt: nowIso(), ...p });
    this.db.posts.push(full);
    this.emit({ type: "post.created", post: full });
    return full;
  }

  tasks(): TaskItem[] {
    const out: TaskItem[] = [];
    for (const a of this.db.approvals.filter((x) => x.status === "pending"))
      out.push({ id: `t_${a.id}`, group: "needs_you", title: `${a.askingLabel} wants to run ${a.tool}`, agentId: a.askingAgentId, channelId: a.channelId, ref: { type: "approval", id: a.id }, at: a.createdAt });
    for (const s of this.db.secretRequests.filter((x) => x.status === "pending"))
      out.push({ id: `t_${s.id}`, group: "needs_you", title: `${this.agent(s.agentId).name} needs ${s.name}`, agentId: s.agentId, channelId: s.channelId, ref: { type: "secret_request", id: s.id }, at: s.createdAt });
    for (const o of this.db.outbox.filter((x) => x.status === "queued"))
      out.push({ id: `t_${o.id}`, group: "held", title: o.summary, agentId: null, channelId: o.channelId, ref: { type: "outbox", id: o.id }, at: o.createdAt });
    for (const r of this.db.runs.filter((x) => x.status === "running" || x.status === "waiting_children"))
      out.push({ id: `t_${r.id}`, group: "running", title: r.phaseDetail ?? `${this.agent(r.agentId).name} is working`, agentId: r.agentId, channelId: this.runChannel(r), ref: { type: "run", id: r.id }, at: r.startedAt });
    for (const r of this.db.runs.filter((x) => x.status === "queued"))
      out.push({ id: `t_${r.id}`, group: "queued", title: `${this.agent(r.agentId).name}: queued run`, agentId: r.agentId, channelId: this.runChannel(r), ref: { type: "run", id: r.id }, at: r.startedAt });
    for (const w of this.db.waits.filter((x) => x.status === "waiting"))
      out.push({ id: `t_${w.id}`, group: "waiting", title: w.description, agentId: w.agentId, channelId: null, ref: { type: "wait", id: w.id }, at: w.createdAt });
    for (const rt of this.db.routines.filter((x) => !x.paused && x.nextRunAt))
      out.push({ id: `t_${rt.id}`, group: "scheduled", title: `${rt.name} · ${whenWords(new Date(rt.nextRunAt!))}`, agentId: rt.agentId, channelId: rt.postToChannelId, ref: { type: "routine", id: rt.id }, at: rt.nextRunAt! });
    for (const rt of this.db.routines.filter((x) => x.lastRun?.status === "failed"))
      out.push({ id: `t_f_${rt.id}`, group: "failed", title: `${rt.name}: last run failed`, agentId: rt.agentId, channelId: rt.postToChannelId, ref: { type: "routine", id: rt.id }, at: rt.lastRun!.at });
    return out;
  }
  pushTasks() {
    this.emit({ type: "tasks.changed", items: this.tasks() });
  }

  // ---- routes ------------------------------------------------------------------------------

  handlers: Record<string, Handler> = {
    bootstrap: () => {
      const agents = this.db.agents.filter((a) => !a.deleted).map((a) => this.summary(a));
      const channels = this.db.channels.map((c) => this.channelView(c));
      const waitingTotal = this.db.approvals.filter((a) => a.status === "pending").length + this.db.secretRequests.filter((s) => s.status === "pending").length + this.db.suggestions.filter((s) => s.status === "pending").length;
      return {
        serverVersion: "mock-0.1.0",
        settings: this.db.settings,
        agents,
        channels,
        homeChannelId: "ch_home",
        waitingTotal,
        fleet: { needsYou: agents.filter((a) => a.status === "needs_you").length, working: agents.filter((a) => a.status === "working").length },
        spendToday: { usd: this.db.spendUsd, capUsd: this.db.settings.dailySpendCapUsd },
        modelReady: this.db.modelReady,
        connectorDriver: "wasm",
        features: ["connectors", "routines", "webhooks", "memory", "docs", "ledger"],
      };
    },
    listStarters: () => this.db.starters,
    listAgents: () => this.db.agents.filter((a) => !a.deleted).map((a) => this.summary(a)),
    getAgent: (p) => this.agent(p.id!),
    createAgent: (_p, b) => {
      const id = mkId("ag");
      const starter = this.db.starters.find((s) => s.id === b.starter);
      const colors = ["breeze", "honey", "matcha", "purplehaze", "salmon", "ruby"];
      const a: Agent = {
        id, slug: String(b.name).toLowerCase().replace(/[^a-z0-9]+/g, "-"), name: b.name, description: b.description ?? null,
        avatar: { seed: id, color: colors[this.db.agents.length % colors.length]! }, isDefault: false, starter: b.starter ?? null, archived: false, deleted: false,
        config: {
          ...this.db.agents[1]!.config, persona: "", role: null, roleLocked: false, model: b.model ?? this.db.settings.defaultModel,
          toolScope: { builtins: ["web_search", "web_read", "memory", "routines"], packages: [], mcpServers: [], skills: null },
          autonomyCeiling: starter?.autonomyCeiling ?? null, canHandTo: [], ...(b.config ?? {}),
        },
        configVersion: 1, dmChannelId: `ch_dm_${id}`, createdAt: nowIso(), updatedAt: nowIso(),
      };
      this.db.agents.push(a);
      this.db.status[id] = { status: "idle", unread: false };
      const ch: Channel = { id: a.dmChannelId, kind: "dm", slug: null, title: a.name, instructions: null, agentId: id, leadAgentId: id, memberAgentIds: [id], agentWakes: false, letAgentsDecide: false, replyMode: "one", workingFolder: null, archived: false, unread: false, working: false, waitingCount: 0, routineCount: 0, createdAt: nowIso() };
      this.db.channels.push(ch);
      this.pushAgent(id);
      this.pushChannel(ch.id);
      this.ledger("agent", `Created agent ${a.name}`, "user");
      // The agent writes its own role shortly after creation (§2.1).
      setTimeout(() => {
        a.config.role = starter ? `${starter.description} I report back in short bullet points with links.` : `I help with whatever ${a.name} is asked to do, and say when something is outside what I can reach.`;
        a.configVersion++;
      }, 1500);
      return a;
    },
    updateAgent: (p, b) => {
      const a = this.agent(p.id!);
      if (b.name != null) a.name = b.name;
      if (b.description !== undefined) a.description = b.description;
      if (b.avatar) a.avatar = b.avatar;
      if (b.config) a.config = { ...a.config, ...b.config };
      a.configVersion++;
      a.updatedAt = nowIso();
      this.pushAgent(a.id);
      const dm = this.db.channels.find((c) => c.id === a.dmChannelId);
      if (dm && dm.kind === "dm") { dm.title = a.name; this.pushChannel(dm.id); }
      return a;
    },
    reinferRole: async (p) => {
      const a = this.agent(p.id!);
      await sleep(900);
      a.config.role = `I'm ${a.name}. ${a.description ?? "I take requests in my DM and in channels I'm in."} I keep answers short and say what I could not check.`;
      a.config.roleLocked = false;
      a.configVersion++;
      return a;
    },
    archiveAgent: (p) => { const a = this.agent(p.id!); a.archived = true; this.pushAgent(a.id); return a; },
    unarchiveAgent: (p) => { const a = this.agent(p.id!); a.archived = false; this.pushAgent(a.id); return a; },
    agentDeleteImpact: (p) => {
      const a = this.agent(p.id!);
      const blockers: string[] = [];
      if (this.db.runs.some((r) => r.agentId === a.id && r.status === "running")) blockers.push(`${a.name} is working. Stop the run first.`);
      if (this.db.approvals.some((x) => x.askingAgentId === a.id && x.status === "pending")) blockers.push("A write is waiting for your approval.");
      return { blockers, routines: this.db.routines.filter((r) => r.agentId === a.id).map((r) => ({ id: r.id, name: r.name })) };
    },
    deleteAgent: (p, b) => {
      const a = this.agent(p.id!);
      for (const [rid, act] of Object.entries(b.routineActions ?? {})) {
        if (act === "delete") this.db.routines = this.db.routines.filter((r) => r.id !== rid);
        else { const r = this.db.routines.find((x) => x.id === rid); if (r) { r.agentId = (act as { reassignTo: string }).reassignTo; this.emit({ type: "routine.updated", routine: r }); } }
      }
      a.deleted = true;
      this.db.channels = this.db.channels.filter((c) => c.id !== a.dmChannelId);
      this.ledger("agent", `Deleted agent ${a.name}`, "user");
      return { ok: true };
    },
    agentRecentWork: (p) => {
      const a = this.agent(p.id!);
      const out: { kind: "delegated" | "routine"; title: string; channelId: string; postId: string | null; at: string }[] = [];
      for (const b of this.db.batches) for (const c of b.children) if (c.agentId === a.id) out.push({ kind: "delegated", title: c.question ?? c.label, channelId: a.dmChannelId, postId: null, at: b.createdAt });
      for (const r of this.db.routines.filter((x) => x.agentId === a.id && x.lastRun)) out.push({ kind: "routine", title: r.name, channelId: r.postToChannelId, postId: r.lastRun!.postId, at: r.lastRun!.at });
      return out.sort((x, y) => y.at.localeCompare(x.at));
    },
    agentMemory: (p) => this.db.memory.filter((m) => m.agentId === p.id || m.scope === "shared" || m.scope === "user_profile"),
    agentTools: (p) => {
      const a = this.agent(p.id!);
      const eff = (e: Effect) => (e === "read" ? "Never asks." : e === "write" ? "Asks unless you chose Always allow." : "Asks every time.");
      const builtinEffect: Record<string, Effect> = { web_search: "read", web_read: "read", memory: "write", routines: "write", delegate: "read", spawn_subagent: "read", shell: "destructive" };
      const out = a.config.toolScope.builtins.map((n) => ({ name: n, source: "Built in", effect: builtinEffect[n] ?? "read", effectText: eff(builtinEffect[n] ?? "read") }));
      for (const pid of a.config.toolScope.packages) {
        const pkg = this.db.connectors.find((c) => c.id === pid);
        if (pkg) for (const t of pkg.manifest.tools) out.push({ name: t.name, source: pkg.title, effect: t.effect, effectText: eff(t.effect) });
      }
      return out;
    },

    listChannels: () => this.db.channels.map((c) => this.channelView(c)),
    createChannel: (_p, b) => {
      const id = mkId("ch");
      const c: Channel = { id, kind: "topic", slug: b.slug, title: b.title, instructions: b.instructions ?? null, agentId: null, leadAgentId: b.leadAgentId ?? b.memberAgentIds?.[0] ?? "ag_home", memberAgentIds: b.memberAgentIds ?? [b.leadAgentId ?? "ag_home"], agentWakes: false, letAgentsDecide: false, replyMode: "one", workingFolder: null, archived: false, unread: false, working: false, waitingCount: 0, routineCount: 0, createdAt: nowIso() };
      this.db.channels.push(c);
      this.pushChannel(id);
      return c;
    },
    updateChannel: (p, b) => {
      const c = this.channel(p.id!);
      Object.assign(c, Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)));
      if (b.leadAgentId && !c.memberAgentIds.includes(b.leadAgentId)) c.memberAgentIds = [b.leadAgentId, ...c.memberAgentIds];
      this.pushChannel(c.id);
      return this.channelView(c);
    },
    addMembers: (p, b) => {
      const c = this.channel(p.id!);
      const added = (b.agentIds as string[]).filter((id) => !c.memberAgentIds.includes(id));
      c.memberAgentIds = [...c.memberAgentIds, ...added];
      for (const id of added) this.addPost({ channelId: c.id, kind: "system", text: `${this.agent(id).name} joined` });
      this.pushChannel(c.id);
      return this.channelView(c);
    },
    timeline: (p, _b, q) => {
      const c = this.channel(p.id!);
      const all = this.db.posts.filter((x) => x.channelId === c.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const before = q.get("before");
      const limit = Number(q.get("limit") ?? 50);
      const end = before ? all.findIndex((x) => x.id === before) : all.length;
      const posts = all.slice(Math.max(0, end - limit), end);
      const runIds = new Set(posts.map((x) => x.runId).filter(Boolean));
      const convIds = new Set(posts.map((x) => x.conversationId).filter(Boolean));
      const batchIds = new Set(posts.flatMap((x) => x.attachments.filter((a) => a.type === "fanout" || a.type === "delegation_pointer").map((a) => (a as { batchId: string }).batchId)));
      const activeRuns = this.db.runs.filter((r) => !["completed", "failed", "stopped", "interrupted"].includes(r.status) && this.runChannel(r) === c.id);
      return {
        posts,
        workCards: this.db.workCards.filter((w) => w.channelId === c.id),
        batches: this.db.batches.filter((b) => batchIds.has(b.id) || runIds.has(b.parentRunId) || activeRuns.some((r) => r.id === b.parentRunId)),
        approvals: this.db.approvals.filter((a) => a.channelId === c.id),
        secretRequests: this.db.secretRequests.filter((s) => s.channelId === c.id),
        outbox: this.db.outbox.filter((o) => o.channelId === c.id),
        waits: this.db.waits.filter((w) => convIds.has(w.conversationId)),
        activeRuns,
        hasMore: end - limit > 0,
      };
    },
    getFile: (p) => this.file(p.id!).ref,
    fileText: (p, _b, q) => {
      const f = this.file(p.id!);
      if (f.text == null) throw new ApiError(404, "no_text", "This file has no text");
      const from = Math.max(0, Number(q.get("from") ?? 0));
      const to = Math.min(f.text.length, Number(q.get("to") ?? from + 20_000));
      return { text: f.text.slice(from, to), from, to, total: f.text.length };
    },
    sendMessage: (p, b) => {
      const c = this.channel(p.id!);
      const dup = this.db.posts.find((x) => (x as Post & { clientId?: string }).clientId === b.clientId);
      if (dup) return { post: dup, queuedFor: [], startedRuns: [] };
      const fileIds: string[] = b.fileIds ?? [];
      if (!b.text.trim() && !fileIds.length) throw new ApiError(400, "empty", "Write a message or attach a file");
      const fileAtts = fileIds.map((id) => { const r = this.file(id).ref; return { type: "file" as const, fileId: r.id, name: r.name, mime: r.mime, size: r.size, kind: r.kind }; });
      const mentions = this.db.agents.filter((a) => !a.deleted && new RegExp(`@${a.slug}\\b`, "i").test(b.text)).map((a) => a.id);
      const target = c.kind === "topic" ? (mentions.find((m) => c.memberAgentIds.includes(m)) ?? mentions[0] ?? c.leadAgentId!) : c.agentId!;
      const conversationId = conv(c.id, target);
      const userPost = mkPost({ channelId: c.id, conversationId, kind: "user", text: b.text, mentions, attachments: fileAtts, createdAt: nowIso() });
      (userPost as Post & { clientId?: string }).clientId = b.clientId;
      this.db.posts.push(userPost);
      setTimeout(() => this.emit({ type: "post.created", post: userPost }), 0);
      const busy = this.db.runs.find((r) => r.conversationId === conversationId && ["running", "waiting_approval", "waiting_children", "queued"].includes(r.status));
      if (busy) return { post: userPost, queuedFor: [target], startedRuns: [] };
      if (c.kind === "topic" && mentions.length && !c.memberAgentIds.includes(target)) {
        c.memberAgentIds.push(target);
        setTimeout(() => { this.addPost({ channelId: c.id, kind: "system", text: `${this.agent(target).name} joined` }); this.pushChannel(c.id); }, 50);
      }
      const r = mkRun({ agentId: target, conversationId, status: "running", phase: "thinking", startedAt: nowIso(), endedAt: null, usage: { inputTokens: 0, outputTokens: 0, cacheRead: 0, usd: 0 } });
      this.db.runs.push(r);
      const lower = b.text.toLowerCase();
      if (c.kind === "topic") void this.guard(r, () => this.simChannelRun(r, c, userPost));
      else if (/token|secret|key/.test(lower)) void this.guard(r, () => this.simSecretRun(r, c));
      else void this.guard(r, () => this.simFullRun(r, c, userPost));
      return { post: userPost, queuedFor: [], startedRuns: [r.id] };
    },
    newTopic: (p) => {
      const c = this.channel(p.id!);
      this.addPost({ channelId: c.id, kind: "session_divider", text: "New topic\n\nNothing carried over. Memory and routines stay." });
      return { ok: true };
    },
    markRead: (p) => {
      const c = this.channel(p.id!);
      c.unread = false;
      if (c.agentId && this.db.status[c.agentId]) { this.db.status[c.agentId]!.unread = false; this.pushAgent(c.agentId); }
      this.pushChannel(c.id);
      return { ok: true };
    },
    answerSuggestion: (p, b) => {
      const s = this.db.suggestions.find((x) => x.id === p.id);
      if (!s) throw new ApiError(404, "not_found", "Suggestion not found");
      s.status = b.accept ? "accepted" : "dismissed";
      let channel: Channel | null = null;
      if (b.accept) {
        channel = this.handlers.createChannel!({}, { slug: s.slug, title: s.title, leadAgentId: "ag_home", memberAgentIds: ["ag_home"] }, new URLSearchParams()) as Channel;
        this.addPost({ channelId: "ch_home", kind: "system", text: `Created #${s.slug}${b.move?.length ? ` and moved ${b.move.length} conversation${b.move.length > 1 ? "s" : ""}` : ""}` });
      }
      this.pushChannel("ch_home");
      this.pushAgent("ag_home");
      return { channel };
    },
    moveConversation: () => ({ ok: true }),

    getRun: (p) => {
      const r = this.db.runs.find((x) => x.id === p.id);
      if (!r) throw new ApiError(404, "not_found", "Run not found");
      const toolCalls = this.db.workCards.filter((w) => w.runId === r.id).flatMap((w) => w.calls);
      return { run: r, toolCalls, children: this.db.runs.filter((x) => x.parentRunId === r.id) };
    },
    stopRun: (p) => {
      const r = this.db.runs.find((x) => x.id === p.id);
      if (!r) throw new ApiError(404, "not_found", "Run not found");
      this.stopped.add(r.id);
      for (const [id, res] of this.approvalWaiters) {
        const a = this.db.approvals.find((x) => x.id === id);
        if (a?.runId === r.id) { a.status = "expired"; res(a); }
      }
      return { ok: true };
    },
    messageRun: () => ({ ok: true }),
    answerChildQuestion: () => ({ ok: true }),

    answerApproval: (p, b) => {
      const a = this.db.approvals.find((x) => x.id === p.id);
      if (!a) throw new ApiError(404, "not_found", "Approval not found");
      if (a.status !== "pending") return a;
      a.status = b.decision === "approve" ? "approved" : "denied";
      a.answeredScope = b.decision === "approve" ? (b.scope ?? "once") : null;
      this.emit({ type: "approval.updated", approval: a });
      this.ledger("approval", `${a.status === "approved" ? `Allowed ${a.answeredScope === "once" ? "once" : `for this ${a.answeredScope}`}` : "Denied"}: ${a.tool} · ${a.summary}`, "user");
      const w = this.approvalWaiters.get(a.id);
      if (w) { this.approvalWaiters.delete(a.id); w(a); }
      else if (a.id === "ap_pending_research") void this.continueResearch(a);
      this.pushAgent(a.askingAgentId);
      this.pushChannel(a.channelId);
      this.pushTasks();
      return a;
    },
    answerOutbox: (p, b) => {
      const o = this.db.outbox.find((x) => x.id === p.id);
      if (!o) throw new ApiError(404, "not_found", "Outbox item not found");
      o.status = b.decision === "approve" ? "done" : b.decision === "reject" ? "rejected" : "expired";
      o.note = b.note ?? null;
      this.emit({ type: "outbox.updated", item: o });
      if (b.decision === "approve") this.addPost({ channelId: o.channelId, kind: "system", text: `Sent: ${o.summary}` });
      if (b.decision === "reject") this.addPost({ channelId: o.channelId, kind: "system", text: `Rejected: ${o.tool}${b.note ? ` · “${b.note}”` : ""}` });
      this.pushTasks();
      return o;
    },
    answerSecret: (p, b) => {
      const s = this.db.secretRequests.find((x) => x.id === p.id);
      if (!s) throw new ApiError(404, "not_found", "Request not found");
      s.status = b.skip ? "skipped" : "set";
      if (!b.skip) {
        const ex = this.db.secrets.find((x) => x.name === s.name);
        if (ex) ex.updatedAt = nowIso(); else this.db.secrets.push({ name: s.name, createdAt: nowIso(), updatedAt: nowIso() });
        this.ledger("secret", `Saved secret ${s.name}`, "user");
      }
      this.emit({ type: "secret_request.updated", request: s });
      this.secretWaiters.get(s.id)?.();
      this.pushAgent(s.agentId);
      this.pushChannel(s.channelId);
      return s;
    },
    listGrants: () => [],
    getConnectionOffer: () => {
      throw new Error("Not in the mock");
    },
    answerConnectionOffer: () => {
      throw new Error("Not in the mock");
    },
    revokeGrant: () => ({ ok: true }),
    listSecrets: () => this.db.secrets,
    setSecret: (_p, b) => {
      const ex = this.db.secrets.find((x) => x.name === b.name);
      if (ex) { ex.updatedAt = nowIso(); return ex; }
      const m = { name: b.name, createdAt: nowIso(), updatedAt: nowIso() };
      this.db.secrets.push(m);
      this.ledger("secret", `Saved secret ${b.name}`, "user");
      return m;
    },
    deleteSecret: (p) => { this.db.secrets = this.db.secrets.filter((s) => s.name !== p.name); return { ok: true }; },

    listRoutines: (_p, _b, q) => {
      const agentId = q.get("agentId");
      const channelId = q.get("channelId");
      return this.db.routines.filter((r) => (!agentId || r.agentId === agentId) && (!channelId || r.postToChannelId === channelId));
    },
    createRoutine: (_p, b) => {
      const id = mkId("rt");
      const r: Routine = { ...this.routineFrom(b), id, createdByAgentId: null, paused: false, pausedReason: null, resumesAt: null, conversationId: `conv_${id}`, lastRun: null, createdAt: nowIso(), webhook: b.trigger.type === "webhook" ? { url: `https://innbot.local/hooks/${id}` } : null };
      this.db.routines.push(r);
      this.emit({ type: "routine.updated", routine: r });
      this.ledger("routine", `Created routine ${r.name}`, "user");
      this.pushChannel(r.postToChannelId);
      return { routine: r, webhookSecret: b.trigger.type === "webhook" ? `whsec_${Math.random().toString(36).slice(2, 18)}` : null };
    },
    updateRoutine: (p, b) => {
      const r = this.db.routines.find((x) => x.id === p.id);
      if (!r) throw new ApiError(404, "not_found", "Routine not found");
      Object.assign(r, this.routineFrom({ ...r, ...b }));
      this.emit({ type: "routine.updated", routine: r });
      return r;
    },
    runRoutineNow: (p) => {
      const r = this.db.routines.find((x) => x.id === p.id);
      if (!r) throw new ApiError(404, "not_found", "Routine not found");
      const run = mkRun({ agentId: r.agentId, conversationId: r.conversationId, routineId: r.id, status: "running", phase: "thinking", startedAt: nowIso(), endedAt: null });
      this.db.runs.push(run);
      void this.guard(run, () => this.simRoutineRun(run, r));
      return { runId: run.id };
    },
    pauseRoutine: (p) => { const r = this.db.routines.find((x) => x.id === p.id)!; r.paused = true; r.pausedReason = null; this.emit({ type: "routine.updated", routine: r }); return r; },
    resumeRoutine: (p) => { const r = this.db.routines.find((x) => x.id === p.id)!; r.paused = false; r.pausedReason = null; r.resumesAt = null; this.emit({ type: "routine.updated", routine: r }); return r; },
    deleteRoutine: (p) => { this.db.routines = this.db.routines.filter((r) => r.id !== p.id); return { ok: true }; },
    previewSchedule: (_p, b) => {
      const t = b.trigger;
      if (t.type === "repeating") {
        const next = nextRuns(t.cron, 3);
        if (!next.length) throw new ApiError(400, "bad_cron", "That schedule never runs.");
        return { text: cronToWords(t.cron), next: next.map((d) => whenWords(d)) };
      }
      if (t.type === "once") { const d = new Date(t.at); return { text: `Once on ${d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`, next: [whenWords(d)] }; }
      if (t.type === "events") return { text: `When ${t.watch} fires`, next: [] };
      return { text: "When the webhook is called", next: [] };
    },
    cancelWait: (p) => {
      const w = this.db.waits.find((x) => x.id === p.id)!;
      w.status = "cancelled";
      this.emit({ type: "wait.updated", wait: w });
      return w;
    },

    listConnectors: () => this.db.connectors.filter((c) => c.status !== "removed"),
    getConnector: (p) => this.connector(p.id!),
    saveConnectorDraft: (p, b) => {
      const c = this.connector(p.id!);
      c.files = b.files;
      return { ok: true, errors: [], hash: c.draftHash };
    },
    testConnector: async (p, b) => {
      const c = this.connector(p.id!);
      const t0 = Date.now();
      await sleep(700 + Math.random() * 600);
      const tool = c.manifest.tools.find((t) => t.name === b.tool);
      const outputs: Record<string, string> = {
        hn_search: JSON.stringify({ ok: true, stories: [{ id: "42118811", title: "Durable execution is overrated", points: 212 }, { id: "42117002", title: "Show HN: We moved our agents to Inngest", points: 88 }] }, null, 2),
        reddit_search: JSON.stringify({ ok: true, posts: [{ title: "Temporal alternatives for a small team?", score: 41 }] }, null, 2),
        feed_read: JSON.stringify({ ok: true, entries: [{ title: "Trigger.dev v4: realtime", date: "Fri, 14 Nov 2026" }] }, null, 2),
        x_search: JSON.stringify({ ok: false, error: "X_BEARER_TOKEN is not set" }, null, 2),
      };
      const ok = b.tool !== "x_search";
      return { tool: b.tool, ok: tool?.effect === "read" ? ok : true, output: outputs[b.tool] ?? JSON.stringify({ ok: true, dryRun: true, note: "Writes are recorded, not sent, during tests." }, null, 2), replayed: tool?.effect !== "read", driver: c.lastDriver ?? "wasm", durationMs: Date.now() - t0 };
    },
    activationPlan: (p) => {
      const c = this.connector(p.id!);
      return {
        packageId: c.id, hash: c.draftHash ?? c.activeHash ?? "",
        hosts: c.manifest.hosts, credentials: c.manifest.credentials.map((x) => x.name),
        rateLimit: `${c.manifest.rateLimit.requests} requests per ${c.manifest.rateLimit.perSeconds >= 60 ? `${c.manifest.rateLimit.perSeconds / 60} min` : `${c.manifest.rateLimit.perSeconds}s`}`,
        tools: c.manifest.tools.map((t) => ({ name: t.name, effect: t.effect, untrusted: t.untrusted, movesMoney: t.movesMoney })),
        reachChanges: c.id === "pkg_x" ? ["Adds host upload.x.com", "Adds tool x_delete (destructive)"] : [],
      };
    },
    activateConnector: (p, b) => {
      const c = this.connector(p.id!);
      c.activeHash = b.hash;
      c.status = "active";
      this.ledger("activation", `Activated connector ${c.name} (${c.manifest.tools.length} tools, ${c.manifest.hosts.length} hosts)`, "user");
      return c;
    },
    removeConnector: (p) => { this.connector(p.id!).status = "removed"; return { ok: true }; },

    listMemory: () => this.db.memory,
    updateMemory: (p, b) => { const m = this.db.memory.find((x) => x.id === p.id)!; m.text = b.text; m.unverified = false; m.updatedAt = nowIso(); this.ledger("memory_write", `Edited memory: ${b.text.slice(0, 40)}`, "user"); return m; },
    deleteMemory: (p) => { this.db.memory = this.db.memory.filter((m) => m.id !== p.id); this.ledger("memory_write", "Deleted a memory", "user"); return { ok: true }; },
    pinMemory: (p, b) => { const m = this.db.memory.find((x) => x.id === p.id)!; m.pinned = b.pinned; if (b.pinned) { m.flag = null; m.flagNote = null; } return m; },
    listConsolidations: () => [],
    undoConsolidation: () => { throw new Error("Nothing to undo"); },

    listDocs: () => this.db.docs,
    getDoc: (p) => this.doc(p.id!),
    docHistory: (p) => this.db.docVersions.filter((v) => v.docId === this.doc(p.id!).id).sort((a, b) => b.version - a.version),
    updateDoc: (p, b) => this.saveDoc(this.doc(p.id!), b.body.trimEnd() + "\n", b.note?.trim() || "Edited by you", false),
    revertDoc: (p, b) => {
      const d = this.doc(p.id!);
      const v = this.db.docVersions.find((x) => x.id === b.versionId && x.docId === d.id);
      if (!v) throw new ApiError(400, "bad_request", "That version is not part of this doc.");
      return this.saveDoc(d, v.body, `Reverted to version ${v.version}`, v.unverified);
    },
    docDeleteImpact: (p) => {
      const d = this.doc(p.id!);
      const mentions = (t: string) => t.toLowerCase().includes(d.slug) || t.toLowerCase().includes(d.title.toLowerCase());
      return {
        versions: this.db.docVersions.filter((v) => v.docId === d.id).length,
        routines: this.db.routines.filter((r) => mentions(r.prompt)).map((r) => ({ id: r.id, name: r.name })),
      };
    },
    deleteDoc: (p) => {
      const d = this.doc(p.id!);
      this.db.docs = this.db.docs.filter((x) => x.id !== d.id);
      this.db.docVersions = this.db.docVersions.filter((v) => v.docId !== d.id);
      this.ledger("doc", `Deleted doc ${d.title}`, "user");
      return { ok: true };
    },

    tasks: () => this.tasks(),
    usage: () => ({
      today: { usd: this.db.spendUsd, inputTokens: 1_240_000, outputTokens: 38_000, cacheHitRate: 0.71 },
      byRoutine: this.db.routines.map((r, i) => ({ routineId: r.id, name: r.name, usdToday: [0.42, 0, 0.12, 0, 0.03][i] ?? 0, capUsd: r.caps.usdPerDay })),
      byAgent: this.db.agents.map((a, i) => ({ agentId: a.id, usdToday: [1.21, 0.62, 0.48, 0.41, 0.12][i] ?? 0 })),
    }),
    ledger: () => ({ intact: true, count: this.db.ledger.length, entries: this.db.ledger }),
    getSettings: () => this.db.settings,
    updateSettings: (_p, b) => { Object.assign(this.db.settings, b); return this.db.settings; },
    listProviders: () => this.db.providers,
    saveProvider: async (_p, b) => {
      await sleep(800);
      if (!b.apiKey || b.apiKey.length < 8) return { ok: false, message: `${b.label} rejected the key: it looks too short.`, provider: null };
      const prov = { id: mkId("prov"), kind: b.kind, label: b.label, baseUrl: b.baseUrl, keySet: true, models: this.db.providers[0]!.models };
      if (!this.db.providers.some((x) => x.kind === b.kind)) this.db.providers.push(prov);
      this.db.modelReady = true;
      return { ok: true, message: `Key works — ${prov.models.length} models`, provider: prov };
    },

    // ---- contract gaps ----
    getSuggestion: (p) => {
      const s = this.db.suggestions.find((x) => x.id === p.id);
      if (!s) throw new ApiError(404, "not_found", "Suggestion not found");
      return s;
    },
    getConversation: (p) => {
      const id = p.id!;
      const batch = this.db.batches.find((b) => b.children.some((c) => c.conversationId === id));
      const child = batch?.children.find((c) => c.conversationId === id);
      const routine = this.db.routines.find((r) => r.conversationId === id);
      const agentId = child?.agentId ?? routine?.agentId ?? "ag_home";
      const posts: Post[] = this.db.posts.filter((x) => x.conversationId === id && x.channelId === "__conv");
      if (!posts.length && child) {
        posts.push(
          mkPost({ channelId: "__conv", conversationId: id, kind: "user", authorLabel: "brief", text: child.question ?? child.label, createdAt: batch!.createdAt }),
          ...(child.report ? [mkPost({ channelId: "__conv", conversationId: id, kind: "subagent", authorAgentId: agentId, authorLabel: `${this.agent(agentId).slug}/${child.label}`, text: child.report, tainted: true, createdAt: batch!.createdAt })] : []),
          ...(child.status === "failed" ? [mkPost({ channelId: "__conv", conversationId: id, kind: "system", text: "Stopped: the signups export timed out", createdAt: batch!.createdAt })] : []),
        );
      }
      const view: ConversationView = {
        conversationId: id, title: child ? `${this.agent(agentId).slug}/${child.label}` : routine ? routine.name : "Conversation", agentId,
        posts, workCards: [], batches: [], approvals: this.db.approvals.filter((a) => a.conversationId === id), secretRequests: [],
        activeRunId: child && (child.status === "running" || child.status === "asking") ? child.runId : null,
      };
      return view;
    },
    listRuns: (_p, _b, q) => {
      const agentId = q.get("agentId");
      const out: RunListItem[] = this.db.runs.filter((r) => !agentId || r.agentId === agentId).map((r) => {
        const rt = r.routineId ? this.db.routines.find((x) => x.id === r.routineId) : null;
        const first = this.db.posts.filter((p) => p.conversationId === r.conversationId && p.kind === "user").pop();
        return { ...r, title: rt?.name ?? first?.text.slice(0, 80) ?? "Run", channelId: this.runChannel(r) };
      });
      return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    },
    answerSignIn: () => ({ ok: true }),
  };

  connector(id: string): ConnectorPackage {
    const c = this.db.connectors.find((x) => x.id === id);
    if (!c) throw new ApiError(404, "not_found", "Connector not found");
    return c;
  }

  routineFrom(b: any): Omit<Routine, "id" | "createdByAgentId" | "paused" | "pausedReason" | "resumesAt" | "conversationId" | "lastRun" | "createdAt" | "webhook"> {
    const t = b.trigger as Routine["trigger"];
    const next = t.type === "repeating" ? nextRuns(t.cron, 1)[0]?.toISOString() ?? null : t.type === "once" ? t.at : null;
    const text = t.type === "repeating" ? cronToWords(t.cron) : t.type === "once" ? `Once on ${new Date(t.at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}` : t.type === "events" ? `When ${t.watch} fires` : "When the webhook is called";
    return {
      agentId: b.agentId, name: b.name, prompt: b.prompt, trigger: t, postToChannelId: b.postToChannelId, alsoSendTo: b.alsoSendTo ?? [],
      initiative: b.initiative ?? "digest", quietHours: b.quietHours ?? null, urgent: b.urgent ?? false, gate: b.gate ?? null,
      caps: b.caps ?? { runsPerDay: null, usdPerDay: null, tokensPerRun: null }, autonomy: b.autonomy ?? null, nextRunAt: next, scheduleText: text,
    };
  }

  doc(ref: string) {
    const d = this.db.docs.find((x) => x.id === ref || x.slug === ref);
    if (!d) throw new ApiError(404, "not_found", "Doc not found.");
    return d;
  }

  saveDoc(d: DB["docs"][number], body: string, note: string, unverified: boolean) {
    if (body === d.body) return d;
    const version = d.version + 1;
    this.db.docVersions.push({ id: mkId("dv"), docId: d.id, version, body, author: "user", authorAgentId: null, note, section: null, unverified, runId: null, createdAt: nowIso() });
    Object.assign(d, { body, version, updatedAt: nowIso(), updatedBy: "user", tainted: unverified });
    this.ledger("doc", `You updated ${d.title}`, "user");
    this.emit({ type: "doc.updated", doc: { ...d } });
    return { ...d };
  }

  ledger(kind: DB["ledger"][number]["kind"], summary: string, actor: string) {
    const prev = this.db.ledger[0];
    const seq = (prev?.seq ?? 0) + 1;
    this.db.ledger.unshift({ id: mkId("led"), seq, kind, summary, actor, ref: null, data: {}, prevHash: prev?.hash ?? "0".repeat(64), hash: Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join(""), createdAt: nowIso() });
  }

  // ---- simulation --------------------------------------------------------------------------

  async guard(r: Run, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (e) {
      const ch = this.runChannel(r);
      if (e instanceof Stopped) {
        this.endRun(r, "stopped");
        this.addPost({ channelId: ch, conversationId: r.conversationId, kind: "system", text: "Stopped. Nothing after the last step ran." });
      } else {
        console.error(e);
        this.endRun(r, "failed", String(e));
        this.addPost({ channelId: ch, conversationId: r.conversationId, kind: "system", text: "The run failed. Try again, or check Activity for details." });
      }
    }
  }

  check(r: Run) {
    if (this.stopped.has(r.id)) throw new Stopped();
  }

  async tick(r: Run, ms: number) {
    const step = 100;
    for (let t = 0; t < ms; t += step) {
      await sleep(step);
      this.check(r);
    }
  }

  phase(r: Run, phase: Run["phase"], detail: string | null) {
    r.phase = phase;
    r.phaseDetail = detail;
    const channelId = this.runChannel(r);
    this.emit({ type: "run.phase", runId: r.id, channelId, agentId: r.agentId, phase, detail, startedAt: nowIso() });
    this.emit({ type: "run.updated", run: r, channelId });
  }

  startRun(r: Run, channelId: string) {
    this.emit({ type: "run.updated", run: r, channelId });
    this.setStatus(r.agentId, "working");
    this.pushChannel(channelId);
    this.pushTasks();
  }

  endRun(r: Run, status: Run["status"], error?: string) {
    r.status = status;
    r.phase = "idle";
    r.phaseDetail = null;
    r.endedAt = nowIso();
    r.error = error ?? null;
    for (const w of this.db.workCards) if (w.runId === r.id && !w.endedAt) w.endedAt = nowIso();
    const channelId = this.runChannel(r);
    this.emit({ type: "run.phase", runId: r.id, channelId, agentId: r.agentId, phase: "idle", detail: null, startedAt: nowIso() });
    this.emit({ type: "run.updated", run: r, channelId });
    const stillBusy = this.db.runs.some((x) => x.agentId === r.agentId && x.id !== r.id && x.status === "running");
    this.setStatus(r.agentId, stillBusy ? "working" : status === "failed" ? "idle" : "done_recently");
    this.pushChannel(channelId);
    this.pushTasks();
    this.db.spendUsd += r.usage.usd || 0.04;
    this.emit({ type: "spend.updated", usd: Math.round(this.db.spendUsd * 100) / 100, capUsd: this.db.settings.dailySpendCapUsd });
  }

  async stream(r: Run, kind: "run.delta" | "run.reasoning", text: string, speed = 18) {
    const channelId = this.runChannel(r);
    let i = 0;
    while (i < text.length) {
      const n = 2 + Math.floor(Math.random() * 6);
      i += n;
      this.emit({ type: kind, runId: r.id, channelId, text: text.slice(0, i) });
      await sleep(speed);
      this.check(r);
    }
  }

  async tool(r: Run, cardId: string, channelId: string, name: string, summary: string, opts: { ms?: number; effect?: Effect; output?: string; untrusted?: boolean; input?: unknown; fail?: boolean } = {}) {
    const c: ToolCall = mkCall({ runId: r.id, name, summary, effect: opts.effect ?? "read", untrusted: !!opts.untrusted, input: opts.input ?? { query: summary }, status: "running", startedAt: nowIso(), endedAt: null, output: null });
    this.ensureCard(r, cardId, channelId).calls.push(c);
    this.phase(r, "tool", `Running ${name}`);
    this.emit({ type: "toolcall.updated", call: c, channelId, workCardId: cardId });
    await this.tick(r, opts.ms ?? 900);
    c.status = opts.fail ? "error" : "ok";
    c.endedAt = nowIso();
    c.output = opts.output ?? (opts.fail ? "Timed out after 15s" : '{ "ok": true }');
    if (opts.untrusted) r.tainted = true;
    this.emit({ type: "toolcall.updated", call: { ...c }, channelId, workCardId: cardId });
    r.usage.inputTokens += 4000;
    r.usage.usd += 0.012;
    return c;
  }

  ensureCard(r: Run, cardId: string, channelId: string) {
    let wc = this.db.workCards.find((w) => w.id === cardId);
    if (!wc) {
      const last = this.db.posts.filter((p) => p.channelId === channelId).pop();
      wc = { id: cardId, runId: r.id, channelId, afterPostId: last?.id ?? null, calls: [], startedAt: nowIso(), endedAt: null };
      this.db.workCards.push(wc);
    }
    return wc;
  }

  waitApproval(a: Approval, timeoutMs: number): Promise<Approval | "timeout"> {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.approvalWaiters.delete(a.id); resolve("timeout"); }, timeoutMs);
      this.approvalWaiters.set(a.id, (x) => { clearTimeout(t); resolve(x); });
    });
  }

  async askApproval(r: Run, channelId: string, a: Omit<Approval, "id" | "runId" | "conversationId" | "channelId" | "status" | "answeredScope" | "createdAt">) {
    const ap: Approval = { ...a, id: mkId("ap"), runId: r.id, conversationId: r.conversationId, channelId, status: "pending", answeredScope: null, createdAt: nowIso() };
    this.db.approvals.push(ap);
    this.emit({ type: "approval.updated", approval: ap });
    this.addPost({ channelId, conversationId: r.conversationId, kind: "needs_you", needsYou: true, authorAgentId: r.agentId, text: "", attachments: [{ type: "approval", approvalId: ap.id }] });
    r.status = "waiting_approval";
    this.phase(r, "idle", "Waiting for your approval");
    this.pushAgent(r.agentId);
    this.pushChannel(channelId);
    this.pushTasks();
    this.emit({ type: "notify", kind: "approval", title: `${a.askingLabel} wants to run ${a.tool}`, body: a.summary, channelId, refId: ap.id });
    const res = await this.waitApproval(ap, 120_000);
    this.check(r);
    r.status = "running";
    this.emit({ type: "run.updated", run: r, channelId });
    if (res === "timeout") {
      ap.status = "queued";
      this.emit({ type: "approval.updated", approval: ap });
      const ob: OutboxItem = { id: mkId("ob"), approvalId: ap.id, conversationId: r.conversationId, channelId, tool: ap.tool, summary: ap.summary, input: ap.input, status: "queued", note: null, expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(), createdAt: nowIso() };
      this.db.outbox.push(ob);
      this.emit({ type: "outbox.updated", item: ob });
      this.pushAgent(r.agentId);
      this.pushTasks();
      return "queued" as const;
    }
    return res.status === "approved" ? ("approved" as const) : ("denied" as const);
  }

  /** Home/DM: thinking → tools → fan-out → approval → streamed reply. */
  async simFullRun(r: Run, c: Channel, userPost: Post) {
    const channelId = c.id;
    const me = this.agent(r.agentId);
    this.startRun(r, channelId);
    this.phase(r, "thinking", null);
    const t0 = Date.now();
    if (this.db.settings.showReasoning) {
      await this.stream(r, "run.reasoning", `The user wants: "${userPost.text.slice(0, 80)}". I should check what people are saying first, then compare against the brief. Scout covers social, Researcher covers competitor sites. I'll fan out to both, then write a short answer with links. Saving to Notion is a write, so I'll ask.`, 22);
    } else await this.tick(r, 1500);
    const reasoningMs = Date.now() - t0;
    const card = mkId("wc");
    await this.tool(r, card, channelId, "memory", "search: positioning brief", { ms: 500, output: "2 matches: brief lives in Notion › Marketing; prefers short bullets" });
    await this.tool(r, card, channelId, "web_search", "inngest agents launch reaction", { ms: 1100, output: "8 results", untrusted: false });
    await this.tool(r, card, channelId, "hn_search", "query=inngest agents days=7", { ms: 900, untrusted: true, output: JSON.stringify({ stories: [{ title: "Inngest Agents preview", points: 140 }] }) });
    await this.tool(r, card, channelId, "web_read", "inngest.com/blog/agents-preview", { ms: 1200, output: "Title: Introducing Inngest Agents …" });

    // Fan-out
    const kids: SubagentBatch["children"] = [
      { runId: mkId("run"), conversationId: mkId("conv"), label: "social", agentId: "ag_scout", status: "queued", question: "What are people saying about the agents launch this week?", report: null },
      { runId: mkId("run"), conversationId: mkId("conv"), label: "competitors", agentId: "ag_research", status: "queued", question: "How do Temporal and Trigger.dev position their agent features?", report: null },
      { runId: mkId("run"), conversationId: mkId("conv"), label: "pricing-faq", agentId: me.id, status: "queued", question: "Collect the top pricing questions from support threads.", report: null },
    ];
    const batch: SubagentBatch = { id: mkId("batch"), parentRunId: r.id, kind: "delegate", children: kids, createdAt: nowIso() };
    this.db.batches.push(batch);
    this.addPost({ channelId, conversationId: r.conversationId, kind: "agent", authorAgentId: me.id, runId: r.id, text: "I asked three agents.", attachments: [{ type: "fanout", batchId: batch.id }] });
    this.emit({ type: "batch.updated", batch, channelId });
    for (const k of kids) {
      if (k.agentId !== me.id) {
        const dm = this.agent(k.agentId).dmChannelId;
        this.addPost({ channelId: dm, kind: "system", authorAgentId: me.id, text: `${me.name} handed you work`, attachments: [{ type: "delegation_pointer", batchId: batch.id }] });
        this.emit({ type: "batch.updated", batch, channelId: dm });
        this.setStatus(k.agentId, "working");
      }
    }
    r.status = "waiting_children";
    const progress = () => {
      const done = kids.filter((k) => k.status === "done" || k.status === "failed").length;
      this.phase(r, "waiting_agents", `Waiting on ${kids.length} agents · ${done} done`);
      this.emit({ type: "batch.updated", batch: { ...batch, children: kids.map((k) => ({ ...k })) }, channelId });
    };
    for (const k of kids) k.status = "running";
    progress();
    await this.tick(r, 1800);
    kids[1]!.status = "done";
    kids[1]!.report = "Temporal: “durable execution for AI”. Trigger.dev: “agents with realtime”. Neither leads with approvals or cost control.";
    this.setStatus("ag_research", "done_recently");
    progress();
    await this.tick(r, 1400);
    kids[0]!.status = "done";
    kids[0]!.report = "Mostly positive. Recurring words: “simpler”, “no new infra”. Two complaints about pricing clarity.";
    this.setStatus("ag_scout", "done_recently");
    progress();
    await this.tick(r, 1200);
    kids[2]!.status = "done";
    kids[2]!.report = "Top questions: what counts as a step; are retries billed; is there a free tier for agents.";
    progress();
    r.status = "running";

    // Approval for a write
    const ans = await this.askApproval(r, channelId, {
      askingAgentId: me.id, askingLabel: me.name, tool: "notion_update_page", effect: "write",
      summary: "Update “Positioning brief” › Launch reaction section",
      reason: "You keep the brief in Notion, and this changes one section of it.",
      input: { page: "Positioning brief", section: "Launch reaction", text: "Lead with “no new infra”. Add pricing FAQ: steps, retries, free tier." },
      account: "notion:work", host: "api.notion.com",
      allowedScopes: r.tainted ? ["once"] : ["once", "run", "conversation", "always"],
      taintNote: r.tainted ? "This run read Hacker News posts, so only one-time approval is offered." : null,
    });
    const card2 = mkId("wc");
    if (ans === "approved") await this.tool(r, card2, channelId, "notion_update_page", "Positioning brief › Launch reaction", { ms: 800, effect: "write", output: "Updated 1 block" });

    // Reply
    this.phase(r, "writing", null);
    const reply = [
      "Here's the launch reaction, short version:",
      "",
      "- **Sentiment is positive.** People say “simpler” and “no new infra” most often.",
      "- **Competitors lead with durability**, not control. Neither talks about approvals or cost caps, so that's open ground for us.",
      "- **Pricing is the main confusion**: what counts as a step, whether retries are billed, and the free tier for agents.",
      "",
      ans === "approved" ? "I updated the *Launch reaction* section of the positioning brief." : ans === "queued" ? "The brief update is in your outbox; approve it when you're back." : "I didn't change the brief, since you denied the update.",
      "",
      "Want me to draft the pricing FAQ next?",
    ].join("\n");
    await this.stream(r, "run.delta", reply, 16);
    r.usage.outputTokens += 420;
    r.usage.usd += 0.02;
    this.addPost({ channelId, conversationId: r.conversationId, kind: "agent", authorAgentId: me.id, runId: r.id, text: reply, tainted: r.tainted, reasoningMs });
    this.endRun(r, "completed");
    for (const w of this.db.workCards) if (w.runId === r.id && !w.endedAt) w.endedAt = nowIso();
    this.emit({ type: "notify", kind: "run_finished", title: `${me.name} finished`, body: reply.split("\n")[2]?.replace(/\*\*/g, "").slice(2) ?? "Done", channelId, refId: r.id });
  }

  /** Topic channel: lead answers, members work with live lines, posts only. */
  async simChannelRun(r: Run, c: Channel, userPost: Post) {
    const lead = this.agent(r.agentId);
    const channelId = c.id;
    this.startRun(r, channelId);
    await sleep(40);
    this.addPost({ channelId, kind: "system", text: `Sent to @${lead.slug}` });
    this.phase(r, "thinking", null);
    await this.tick(r, 1200);
    const card = mkId("wc");
    await this.tool(r, card, channelId, "memory", "search: brief", { ms: 600 });
    const helpers = c.memberAgentIds.filter((id) => id !== lead.id).slice(0, 2);
    const kids: SubagentBatch["children"] = helpers.map((id, i) => ({
      runId: mkId("run"), conversationId: mkId("conv"), label: ["mentions", "signups", "changelog"][i] ?? "task", agentId: id, status: "running",
      question: [`Find this week's mentions related to: ${userPost.text.slice(0, 60)}`, "Pull signup trends for the last 7 days"][i] ?? "Help", report: null,
    }));
    const childRuns: Run[] = [];
    if (kids.length) {
      const batch: SubagentBatch = { id: mkId("batch"), parentRunId: r.id, kind: "delegate", children: kids, createdAt: nowIso() };
      this.db.batches.push(batch);
      this.addPost({ channelId, kind: "agent", authorAgentId: lead.id, runId: r.id, text: `I asked ${kids.length} agent${kids.length > 1 ? "s" : ""}.`, attachments: [{ type: "fanout", batchId: batch.id }] });
      this.emit({ type: "batch.updated", batch, channelId });
      r.status = "waiting_children";
      this.phase(r, "waiting_agents", `Waiting on ${kids.length} agents · 0 done`);
      for (const k of kids) {
        const cr = mkRun({ agentId: k.agentId, conversationId: conv(channelId, k.agentId), parentRunId: r.id, status: "running", phase: "tool", startedAt: nowIso(), endedAt: null, depth: 1 });
        this.db.runs.push(cr);
        childRuns.push(cr);
        this.setStatus(k.agentId, "working");
        this.emit({ type: "run.phase", runId: cr.id, channelId, agentId: k.agentId, phase: "tool", detail: k.agentId === "ag_scout" ? "Running hn_search" : "Running web_read", startedAt: nowIso() });
        this.emit({ type: "run.updated", run: cr, channelId });
      }
      await this.tick(r, 1600);
      const cr0 = childRuns[0]!;
      this.emit({ type: "run.phase", runId: cr0.id, channelId, agentId: cr0.agentId, phase: "writing", detail: null, startedAt: nowIso() });
      await this.tick(r, 900);
      kids[0]!.status = "done";
      kids[0]!.report = "Six new mentions; two ask about approvals for agents.";
      cr0.tainted = true;
      this.addPost({ channelId, kind: "agent", authorAgentId: cr0.agentId, runId: cr0.id, tainted: true, text: "Six new mentions since yesterday. Two HN comments ask how approvals work for agents; one Reddit thread compares our pricing to Trigger.dev's." });
      this.endRun(cr0, "completed");
      this.phase(r, "waiting_agents", `Waiting on ${kids.length} agents · 1 done`);
      this.emit({ type: "batch.updated", batch: { ...batch, children: kids.map((k) => ({ ...k })) }, channelId });
      if (childRuns[1]) {
        await this.tick(r, 1500);
        const cr1 = childRuns[1];
        kids[1]!.status = "done";
        kids[1]!.report = "Signups up 12% week over week, mostly from the agents docs.";
        this.addPost({ channelId, kind: "agent", authorAgentId: cr1.agentId, runId: cr1.id, text: "Signups are up 12% week over week. Most new ones land on the agents docs first." });
        this.endRun(cr1, "completed");
        this.emit({ type: "batch.updated", batch: { ...batch, children: kids.map((k) => ({ ...k })) }, channelId });
      }
      r.status = "running";
    }
    this.phase(r, "writing", null);
    const reply = "Suggestion for the brief: add a line on **approvals and cost caps**. It's what people ask about and what competitors don't talk about. I'll draft it in the doc unless someone objects.";
    await this.stream(r, "run.delta", reply, 18);
    this.addPost({ channelId, kind: "agent", authorAgentId: lead.id, runId: r.id, text: reply, tainted: childRuns.some((x) => x.tainted), reasoningMs: 4000 });
    this.endRun(r, "completed");
  }

  /** DM: the agent asks for a secret. */
  async simSecretRun(r: Run, c: Channel) {
    const me = this.agent(r.agentId);
    this.startRun(r, c.id);
    this.phase(r, "thinking", null);
    await this.tick(r, 900);
    const sr = { id: mkId("sr"), runId: r.id, channelId: c.id, agentId: me.id, name: "X_BEARER_TOKEN", reason: "I need read access to X's search API to include posts from X in the digest. The token stays on the server and is attached to requests to api.x.com only.", status: "pending" as const, createdAt: nowIso() };
    this.db.secretRequests.push(sr);
    this.emit({ type: "secret_request.updated", request: sr });
    this.addPost({ channelId: c.id, conversationId: r.conversationId, kind: "needs_you", needsYou: true, authorAgentId: me.id, text: "", attachments: [{ type: "secret_request", secretRequestId: sr.id }] });
    this.phase(r, "idle", "Waiting for X_BEARER_TOKEN");
    this.pushAgent(me.id);
    this.pushChannel(c.id);
    this.emit({ type: "notify", kind: "secret", title: `${me.name} needs X_BEARER_TOKEN`, body: "Open to paste it.", channelId: c.id, refId: sr.id });
    await new Promise<void>((res) => this.secretWaiters.set(sr.id, res));
    this.check(r);
    const got = this.db.secretRequests.find((x) => x.id === sr.id)!;
    const card = mkId("wc");
    if (got.status === "set") await this.tool(r, card, c.id, "x_search", "query=inngest", { ms: 1000, untrusted: true, output: "25 posts" });
    this.phase(r, "writing", null);
    const reply = got.status === "set" ? "Thanks. X is connected; tomorrow's digest will include posts from X." : "No problem. I'll leave X out of the digest for now.";
    await this.stream(r, "run.delta", reply);
    this.addPost({ channelId: c.id, conversationId: r.conversationId, kind: "agent", authorAgentId: me.id, runId: r.id, text: reply, tainted: r.tainted });
    this.endRun(r, "completed");
  }

  async simRoutineRun(r: Run, rt: Routine) {
    const channelId = rt.postToChannelId;
    const card = mkId("wc");
    this.setStatus(r.agentId, "working");
    this.emit({ type: "run.updated", run: r, channelId });
    this.phase(r, "thinking", null);
    await this.tick(r, 800);
    await this.tool(r, card, channelId, "hn_search", "query=inngest days=1", { ms: 900, untrusted: true, output: "5 hits" });
    await this.tool(r, card, channelId, "reddit_search", "durable execution", { ms: 900, untrusted: true, output: "3 posts" });
    this.phase(r, "writing", null);
    const text = `**${rt.name}** · 8 mentions\n\n- HN: “Inngest Agents vs. LangGraph” (96 points), mostly favourable.\n- r/selfhosted asks whether innbot runs locally.\n- X: a customer thread on cutting retries cost.`;
    await this.tick(r, 700);
    const p = this.addPost({ channelId, kind: "routine", authorAgentId: r.agentId, runId: r.id, tainted: true, text, attachments: [{ type: "routine_card", routineId: rt.id }] });
    rt.lastRun = { at: nowIso(), status: "ok", postId: p.id };
    this.emit({ type: "routine.updated", routine: rt });
    const ch = this.channel(channelId);
    ch.unread = true;
    this.endRun(r, "completed");
    this.emit({ type: "notify", kind: "routine", title: rt.name, body: "8 mentions", channelId, refId: rt.id });
  }

  async continueResearch(a: Approval) {
    const r = this.db.runs.find((x) => x.id === a.runId)!;
    r.status = "running";
    const wc = this.db.workCards.find((w) => w.runId === r.id)!;
    const queued = wc.calls.find((x) => x.status === "queued");
    if (queued) {
      queued.status = a.status === "approved" ? "running" : "denied";
      this.emit({ type: "toolcall.updated", call: { ...queued }, channelId: a.channelId, workCardId: wc.id });
    }
    this.startRun(r, a.channelId);
    if (queued && a.status === "approved") {
      this.phase(r, "tool", "Running notion_update_page");
      await sleep(900);
      queued.status = "ok";
      queued.endedAt = nowIso();
      queued.output = "Updated 2 rows";
      this.emit({ type: "toolcall.updated", call: { ...queued }, channelId: a.channelId, workCardId: wc.id });
    }
    this.phase(r, "writing", null);
    const text = a.status === "approved" ? "Updated the comparison table: Temporal Growth is $200/mo and Trigger.dev Pro is $50/mo. Both changed this month." : "Left the table as it was. The new prices are: Temporal Growth $200/mo, Trigger.dev Pro $50/mo.";
    await this.stream(r, "run.delta", text);
    this.addPost({ channelId: a.channelId, conversationId: r.conversationId, kind: "agent", authorAgentId: r.agentId, runId: r.id, text, tainted: true });
    wc.endedAt = nowIso();
    this.endRun(r, "completed");
  }

  async finishScoutLive() {
    const r = this.db.runs.find((x) => x.id === "run_scout_live");
    if (!r || r.status !== "running") return;
    const dm = this.agent(r.agentId).dmChannelId;
    this.emit({ type: "run.phase", runId: r.id, channelId: dm, agentId: r.agentId, phase: "writing", detail: null, startedAt: nowIso() });
    await sleep(1500);
    this.addPost({ channelId: dm, kind: "agent", authorAgentId: r.agentId, runId: r.id, tainted: true, text: "Checked Reddit again: nothing new since the morning digest." });
    this.endRun(r, "completed");
  }

  // ---- demo triggers (sidebar › connection › Demo) ------------------------------------------

  demo = {
    secret: () => {
      const c = this.channel(this.agent("ag_scout").dmChannelId);
      const r = mkRun({ agentId: "ag_scout", conversationId: conv(c.id, "ag_scout"), status: "running", phase: "thinking", startedAt: nowIso(), endedAt: null });
      this.db.runs.push(r);
      void this.guard(r, () => this.simSecretRun(r, c));
      return c.id;
    },
    signin: () => {
      this.emit({ type: "signin.requested", id: mkId("si"), service: "LinkedIn", url: "https://www.linkedin.com/login", waiting: 2 });
    },
    routine: () => {
      const rt = this.db.routines.find((x) => x.id === "rt_digest")!;
      this.handlers.runRoutineNow!({ id: rt.id }, undefined, new URLSearchParams());
      return rt.postToChannelId;
    },
    bulk: () => {
      const a = this.agent("ag_analyst");
      const c = this.channel(a.dmChannelId);
      const r = mkRun({ agentId: a.id, conversationId: conv(c.id, a.id), status: "waiting_approval", startedAt: nowIso(), endedAt: null, autonomy: "read_only" });
      this.db.runs.push(r);
      this.emit({ type: "run.updated", run: r, channelId: c.id });
      const files = ["signups-oct.csv", "signups-nov.csv", "survey-responses.csv"];
      for (const f of files) {
        const ap: Approval = { id: mkId("ap"), runId: r.id, conversationId: r.conversationId, channelId: c.id, askingAgentId: a.id, askingLabel: a.name, tool: "drive_read", effect: "read", summary: `Read ${f}`, reason: "Autonomy is set to Read only for Analyst, so reads ask too.", input: { file: f }, account: "google:work", host: "www.googleapis.com", allowedScopes: ["once", "run", "conversation", "always"], taintNote: null, status: "pending", answeredScope: null, createdAt: nowIso() };
        this.db.approvals.push(ap);
        this.emit({ type: "approval.updated", approval: ap });
        this.addPost({ channelId: c.id, conversationId: r.conversationId, kind: "needs_you", needsYou: true, authorAgentId: a.id, text: "", attachments: [{ type: "approval", approvalId: ap.id }] });
      }
      this.pushAgent(a.id);
      this.pushChannel(c.id);
      return c.id;
    },
    suggestion: () => {
      const s = { id: mkId("sug"), slug: "pricing-faq", title: "Pricing FAQ", reason: "Pricing questions came up in three conversations this week.", movable: [{ id: "conv_ch_home_ag_home", label: "Launch reaction (today)" }], status: "pending" as const };
      this.db.suggestions.push(s);
      this.addPost({ channelId: "ch_home", kind: "needs_you", needsYou: true, authorAgentId: "ag_home", text: "Suggest a channel for pricing questions", attachments: [{ type: "channel_suggestion", suggestionId: s.id }] });
      this.pushChannel("ch_home");
      return "ch_home";
    },
    noModel: () => { this.db.modelReady = false; },
    offline: () => {
      this.online = false;
      for (const d of this.downListeners) d();
      setTimeout(() => { this.online = true; for (const o of this.openListeners) o(true); }, 4000);
    },
  };

  openListeners = new Set<(reconnect: boolean) => void>();
  downListeners = new Set<() => void>();

  // ---- dispatch ----------------------------------------------------------------------------

  table = [...Object.entries(routes), ...Object.entries(gapRoutes)].map(([name, r]) => {
    const keys: string[] = [];
    const re = new RegExp("^" + r.path.replace(/:([a-zA-Z]+)/g, (_, k: string) => { keys.push(k); return "([^/]+)"; }) + "$");
    return { name, method: r.method as string, re, keys };
  });

  async request(method: string, fullPath: string, body: unknown) {
    if (!this.online) throw new ApiError(0, "offline", "Can't reach the server");
    const [path, qs] = fullPath.split("?");
    for (const row of this.table) {
      if (row.method !== method) continue;
      const m = row.re.exec(path ?? "");
      if (!m) continue;
      const params: Record<string, string> = {};
      row.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]!)));
      const h = this.handlers[row.name];
      if (!h) throw new ApiError(404, "not_implemented", `Mock has no ${row.name}`);
      await sleep(60 + Math.random() * 120);
      const res = await h(params, body, new URLSearchParams(qs ?? ""));
      return structuredClone(res);
    }
    throw new ApiError(404, "not_found", `No route ${method} ${path}`);
  }
}

export function mockTransport(server: MockServer): Transport {
  return {
    kind: "mock",
    request: (method, path, body) => server.request(method, path, body),
    subscribe({ onEvent, onOpen, onDown }) {
      const l = (e: StreamEvent) => onEvent(structuredClone(e));
      server.listeners.add(l);
      server.openListeners.add(onOpen);
      server.downListeners.add(onDown);
      setTimeout(() => {
        onOpen(false);
        onEvent({ type: "hello", serverVersion: "mock-0.1.0", seq: server.seq });
      }, 0);
      return () => {
        server.listeners.delete(l);
        server.openListeners.delete(onOpen);
        server.downListeners.delete(onDown);
      };
    },
  };
}

