// Right column (§7, §13): the side panel for the open conversation, a run inspector ("See work"),
// or a read-only child conversation opened from a fan-out line.
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Copy, Folder, Pencil, Plus, Star, X } from "lucide-react";
import type { Channel, Memory } from "@innbot/shared";
import { api, ApiError, callGap, type RouteRes } from "../lib/api";
import { toast } from "./Toasts";
import { AddAgents } from "./ChannelHeader";
import { useShallow } from "zustand/react/shallow";
import { loadRoutines, useApp } from "../store/app";
import { openChannel, openPanel, useUI } from "../store/ui";
import type { ConversationView, RunListItem } from "../contract-gaps";
import { agentLabel, dur, relTime, usd } from "../lib/format";
import { Avatar, Button, Dot, EffectTag, IconButton, Spinner, Status, cx } from "./ui";
import { RoutineRow } from "./RoutineRow";
import { MemoryList } from "../screens/MemoryPage";
import { Markdown } from "./Markdown";
import { CallLine } from "./stream/WorkCard";
import { StreamScroller } from "./stream/Stream";
import { AgentHeader, QuietNote, UserMessage } from "./stream/Message";
import { FilePreviewBody } from "./FilePreview";
import { useFileRefs } from "../lib/files";

export function RightPanel({ channelId, overlay, full }: { channelId: string; overlay?: boolean; /** Phones: a full-screen sheet. */ full?: boolean }) {
  const panel = useUI((s) => s.panel);
  const close = () => {
    if (overlay) useUI.setState({ panel: { kind: "info" }, infoOverlay: false });
    else if (panel?.kind !== "info") useUI.setState({ panel: { kind: "info" } });
    else useUI.setState({ panelOpen: false });
  };
  return (
    <aside
      className={cx(
        "flex h-full shrink-0 flex-col bg-bg",
        full ? "sheet-up w-full pb-safe pt-safe px-safe" : "w-panel border-l border-subtle",
        overlay && !full && "sheet-in max-w-[calc(100vw-40px)]",
      )}
      aria-label="Side panel"
      role={full ? "dialog" : undefined}
      aria-modal={full || undefined}
    >
      {panel?.kind === "run" ? (
        <RunInspector runId={panel.runId} onClose={close} />
      ) : panel?.kind === "conversation" ? (
        <ChildConversation conversationId={panel.conversationId} onClose={close} />
      ) : panel?.kind === "file" ? (
        <FilePanel fileId={panel.fileId} name={panel.name} onClose={close} overlay={overlay} />
      ) : (
        <InfoPanel channelId={channelId} onClose={close} />
      )}
    </aside>
  );
}

function PanelHead({ title, onClose, back }: { title: ReactNode; onClose: () => void; back?: boolean }) {
  return (
    <div className={cx("flex h-12 shrink-0 items-center gap-2 border-b border-subtle px-3 touch:pr-1", back ? "touch:pl-1" : "touch:pl-4")}>
      {back && (
        <IconButton label="Back" onClick={() => useUI.setState({ panel: { kind: "info" } })}>
          <ArrowLeft size={16} strokeWidth={1.5} />
        </IconButton>
      )}
      <div className="min-w-0 flex-1 truncate font-medium text-text">{title}</div>
      <IconButton label="Close panel" onClick={onClose}>
        <X size={16} strokeWidth={1.5} />
      </IconButton>
    </div>
  );
}

function FilePanel({ fileId, name, onClose, overlay }: { fileId: string; name?: string; onClose: () => void; overlay?: boolean }) {
  const ref = useFileRefs((s) => s.refs[fileId]);
  const title = ref && ref !== "missing" ? ref.name : (name ?? "File");
  return (
    <>
      <PanelHead title={<span title={title}>{title}</span>} onClose={onClose} back={!overlay} />
      <FilePreviewBody fileId={fileId} />
    </>
  );
}

function Section({ title, count, children, defaultOpen = true, action }: { title: string; count?: number; children: ReactNode; defaultOpen?: boolean; action?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-subtle py-2">
      <div className="flex items-center pr-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-row flex-1 items-center gap-1 px-3 text-left text-sm text-text hover:text-text touch:h-[44px]">
          <ChevronRight size={14} strokeWidth={1.75} className={cx("text-subtle transition-transform duration-base", open && "rotate-90")} />
          {title}
          {count != null && <span className="text-subtle"> · {count}</span>}
        </button>
        {action}
      </div>
      {open && <div className="px-3 pb-2 fade-in">{children}</div>}
    </section>
  );
}

function InfoPanel({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const channel = useApp((s) => s.channels[channelId]);
  if (!channel) return null;
  if (channel.kind === "topic") return <ChannelPanel channel={channel} onClose={onClose} />;
  return channel.agentId ? <AgentPanel agentId={channel.agentId} onClose={onClose} /> : null;
}

// ---- Agent side panel (§13) ------------------------------------------------------------------

function AgentPanel({ agentId, onClose }: { agentId: string; onClose: () => void }) {
  const a = useApp((s) => s.agents[agentId]);
  const routines = useApp(useShallow((s) => Object.values(s.routines).filter((r) => r.agentId === agentId)));
  const [runs, setRuns] = useState<RunListItem[] | null>(null);
  const [runsHidden, setRunsHidden] = useState(false);
  const [recent, setRecent] = useState<RouteRes<"agentRecentWork"> | null>(null);
  const [tools, setTools] = useState<RouteRes<"agentTools"> | null>(null);
  const [memory, setMemory] = useState<Memory[] | null>(null);
  const [usage, setUsage] = useState<RouteRes<"usage"> | null>(null);
  const [role, setRole] = useState<string | null>(null);
  // Shared with me for use only (accounts §13): its setup, tools and memory are its owner's.
  const own = a?.access !== "use";

  useEffect(() => {
    setRuns(null);
    callGap("listRuns", { query: { agentId } }).then(setRuns).catch(() => setRunsHidden(true));
    if (own) {
      api.agentRecentWork({ params: { id: agentId } }).then(setRecent).catch(() => setRecent([]));
      api.agentTools({ params: { id: agentId } }).then(setTools).catch(() => setTools([]));
      api.agentMemory({ params: { id: agentId } }).then(setMemory).catch(() => setMemory([]));
    }
    api.usage().then(setUsage).catch(() => undefined);
    api.getAgent({ params: { id: agentId } }).then((x) => setRole(x.config.role)).catch(() => undefined);
    void loadRoutines({ agentId }).catch(() => undefined);
  }, [agentId, own]);

  if (!a) return null;
  const spend = usage?.byAgent.find((x) => x.agentId === agentId)?.usdToday;

  return (
    <>
      <PanelHead title="Details" onClose={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex items-start gap-3 border-b border-subtle p-4">
          <Avatar name={a.name} avatar={a.avatar} size={36} />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-text">{a.name}</p>
            <p className="font-mono text-xs text-subtle">@{a.slug}</p>
            {a.team ? <p className="text-sm text-muted">Team agent</p> : !own && <p className="text-sm text-muted">Shared by {a.ownerName ?? "a teammate"}</p>}
            <Status status={a.status} className="mt-1 text-sm" />
          </div>
          <Button size="sm" variant="secondary" icon={own ? <Pencil size={14} strokeWidth={1.75} /> : undefined} onClick={() => useUI.setState({ agentSheet: { mode: "edit", agentId } })}>
            {own ? "Edit" : "About"}
          </Button>
        </div>
        {role && <p className="border-b border-subtle px-4 py-3 text-sm text-muted">{role}</p>}

        {!runsHidden && (
          <Section title="All runs" count={runs?.length}>
            {!runs ? (
              <Spinner />
            ) : runs.length === 0 ? (
              <p className="text-sm text-subtle">No runs yet.</p>
            ) : (
              <ul className="-mx-1">
                {runs.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => openPanel({ kind: "run", runId: r.id })} className="flex h-row w-full items-center gap-2 rounded-md px-1 text-left text-sm hover:bg-surface-1 touch:h-[44px]">
                      <Dot status={runDot(r.status)} />
                      <span className="min-w-0 flex-1 truncate text-text">{r.title}</span>
                      <span className="shrink-0 text-xs text-subtle">{relTime(r.startedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        {own && <Section title="Recent work" count={recent?.length}>
          {!recent ? (
            <Spinner />
          ) : recent.length === 0 ? (
            <p className="text-sm text-subtle">Nothing delegated or scheduled yet.</p>
          ) : (
            <ul className="-mx-1">
              {recent.slice(0, 6).map((w, i) => (
                <li key={i}>
                  <button type="button" onClick={() => openChannel(w.channelId)} className="flex min-h-[32px] w-full items-center gap-2 rounded-md px-1 py-1 text-left text-sm hover:bg-surface-1 touch:min-h-[44px]">
                    <span className="shrink-0 text-xs text-subtle">{w.kind === "routine" ? "Routine" : "Handed over"}</span>
                    <span className="min-w-0 flex-1 truncate text-text">{w.title}</span>
                    <span className="shrink-0 text-xs text-subtle">{relTime(w.at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>}

        <Section
          title="Routines"
          count={routines.length}
          action={
            <IconButton label="New routine" onClick={() => useUI.setState({ routineEditor: { routineId: null, agentId } })}>
              <Plus size={14} strokeWidth={1.75} />
            </IconButton>
          }
        >
          {routines.length === 0 ? <p className="text-sm text-subtle">No routines.</p> : <div className="-mx-2">{routines.map((r) => <RoutineRow key={r.id} routine={r} />)}</div>}
        </Section>

        <Section title="Usage" defaultOpen={false}>
          <p className="text-sm text-muted">
            {spend != null ? `${usd(spend)} today` : "No spend today"}
            {usage && <span className="text-subtle"> · cache hit rate {Math.round(usage.today.cacheHitRate * 100)}%</span>}
          </p>
        </Section>

        {own && <Section title="Tools" count={tools?.length} defaultOpen={false}>
          <ul>
            {(tools ?? []).map((t) => (
              <li key={`${t.source}-${t.name}`} className="flex flex-col py-1.5">
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-mono text-text">{t.name}</span>
                  <span className="text-xs text-subtle">{t.source}</span>
                  <EffectTag effect={t.effect as "read" | "write" | "destructive"} className="ml-auto text-xs" />
                </div>
                <span className="text-xs text-muted">{t.effectText}</span>
              </li>
            ))}
          </ul>
        </Section>}

        {own && <Section title="Memory" count={memory?.length} defaultOpen={false}>
          <MemoryList agentId={agentId} />
        </Section>}
      </div>
    </>
  );
}

function runDot(s: string) {
  if (s === "running" || s === "waiting_children") return "working" as const;
  if (s === "waiting_approval") return "needs_you" as const;
  if (s === "failed") return "failed" as const;
  if (s === "queued") return "queued" as const;
  if (s === "completed") return "done" as const;
  return "idle" as const;
}

// ---- Channel side panel ----------------------------------------------------------------------

/**
 * The channel's agents. "Select" turns the list into checkboxes to take several out at once. The
 * channel's editors can remove any agent but the lead; everyone else only their own agents.
 */
function MembersSection({ channel, members }: { channel: Channel; members: string[] }) {
  const agents = useApp((s) => s.agents);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const canRemove = (id: string) => {
    const a = agents[id];
    if (!a || id === channel.leadAgentId) return false;
    return channel.canEdit !== false || (a.access === "owner" && !a.team);
  };
  const removable = channel.kind === "topic" ? members.filter(canRemove) : [];
  const allPicked = removable.length > 0 && removable.every((id) => picked.includes(id));
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const done = () => {
    setSelecting(false);
    setPicked([]);
  };
  // The lead wins ties and answers when choosing who replies fails. Only the channel's editors change it.
  const canLead = channel.kind === "topic" && channel.canEdit !== false;
  const makeLead = async (id: string) => {
    try {
      const c = await api.updateChannel({ params: { id: channel.id }, body: { leadAgentId: id } });
      useApp.setState((s) => ({ channels: { ...s.channels, [c.id]: c } }));
      toast({ kind: "done", text: `${agents[id]?.name ?? "The agent"} now leads #${channel.slug}` });
    } catch (e) {
      toast({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't change the lead." });
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      const c = await api.removeMembers({ params: { id: channel.id }, body: { agentIds: picked } });
      useApp.setState((s) => ({ channels: { ...s.channels, [c.id]: c } }));
      toast({ kind: "done", text: picked.length === 1 ? `Removed ${agents[picked[0]!]?.name ?? "the agent"}` : `Removed ${picked.length} agents` });
      done();
    } catch (e) {
      toast({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't remove them." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Members"
      count={members.length}
      action={
        <span className="flex items-center gap-1">
          {channel.kind === "topic" && !selecting && <AddAgents channel={channel} label="Add" />}
          {removable.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => (selecting ? done() : setSelecting(true))}>
              {selecting ? "Cancel" : "Select"}
            </Button>
          )}
        </span>
      }
    >
      {selecting && (
        <label className="-mx-1 flex h-row cursor-pointer items-center gap-2 rounded-md px-1 text-sm text-muted hover:bg-surface-1 touch:h-[44px]">
          <input type="checkbox" className="accent-[var(--accent)]" checked={allPicked} onChange={() => setPicked(allPicked ? [] : removable)} />
          Select all
        </label>
      )}
      <ul className="-mx-1">
        {members.map((id) => {
          const a = agents[id];
          if (!a) {
            // Another person's agent (their Chief, say): shown, but it isn't yours to open or remove.
            const other = channel.agentDirectory?.find((x) => x.id === id);
            if (!other) return null;
            return (
              <li key={id} className={cx("flex h-row items-center gap-2 px-1 text-sm touch:h-[44px]", selecting && "opacity-60")}>
                <Avatar name={other.name} avatar={other.avatar} ring="var(--bg)" />
                <span className="truncate text-text">{agentLabel(other)}</span>
              </li>
            );
          }
          const inner = (
            <>
              <Avatar name={a.name} avatar={a.avatar} status={a.status} ring="var(--bg)" />
              <span className="text-text">{a.name}</span>
              {id === channel.leadAgentId && (
                <span className="inline-flex items-center gap-1 text-xs text-subtle">
                  <Star size={12} strokeWidth={1.75} className="text-waiting-text" /> Lead
                </span>
              )}
              <span className="ml-auto text-xs text-subtle">{a.status === "working" ? "Working" : ""}</span>
            </>
          );
          return (
            <li key={id}>
              {selecting ? (
                <label className={cx("flex h-row w-full items-center gap-2 rounded-md px-1 text-sm touch:h-[44px]", canRemove(id) ? "cursor-pointer hover:bg-surface-1" : "opacity-60")}>
                  <input type="checkbox" className="accent-[var(--accent)]" disabled={!canRemove(id)} checked={picked.includes(id)} onChange={() => toggle(id)} aria-label={`Select ${a.name}`} />
                  {inner}
                </label>
              ) : (
                <div className="group flex items-center rounded-md hover:bg-surface-1">
                  <button type="button" onClick={() => openChannel(a.dmChannelId)} className="flex h-row min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left text-sm touch:h-[44px]">
                    {inner}
                  </button>
                  {canLead && id !== channel.leadAgentId && (
                    <Button size="sm" variant="ghost" className="shrink-0 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100" onClick={() => void makeLead(id)}>
                      Make lead
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {selecting && (
        <Button variant="danger" size="sm" className="mt-2 w-full" disabled={!picked.length} loading={busy} onClick={() => void remove()}>
          {picked.length ? `Remove ${picked.length} from #${channel.slug}` : "Remove"}
        </Button>
      )}
    </Section>
  );
}

function ChannelPanel({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const agents = useApp((s) => s.agents);
  const routines = useApp(useShallow((s) => Object.values(s.routines).filter((r) => r.postToChannelId === channel.id)));
  useEffect(() => {
    void loadRoutines({ channelId: channel.id }).catch(() => undefined);
  }, [channel.id]);
  const members = [...channel.memberAgentIds].sort((x, y) => (x === channel.leadAgentId ? -1 : y === channel.leadAgentId ? 1 : 0));
  return (
    <>
      <PanelHead title={`#${channel.slug}`} onClose={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {channel.instructions && <p className="border-b border-subtle px-4 py-3 text-sm text-muted">{channel.instructions}</p>}
        <MembersSection channel={channel} members={members} />
        <Section
          title="Routines posting here"
          count={routines.length}
          action={
            <IconButton label="New routine" onClick={() => useUI.setState({ routineEditor: { routineId: null, channelId: channel.id } })}>
              <Plus size={14} strokeWidth={1.75} />
            </IconButton>
          }
        >
          {routines.length === 0 ? <p className="text-sm text-subtle">None yet.</p> : <div className="-mx-2">{routines.map((r) => <RoutineRow key={r.id} routine={r} />)}</div>}
        </Section>
        <Section title="Wakes">
          <p className="text-sm text-muted">
            {channel.agentWakes
              ? "Agents can wake each other here: at most 3 times per pair an hour and 20 a day."
              : "Only your messages wake agents here."}
          </p>
        </Section>
        {channel.workingFolder && (
          <Section title="Folder">
            <p className="inline-flex items-center gap-1 font-mono text-xs text-muted">
              <Folder size={14} strokeWidth={1.75} /> {channel.workingFolder}
            </p>
          </Section>
        )}
      </div>
    </>
  );
}

// ---- Run inspector (§8.3) --------------------------------------------------------------------

function RunInspector({ runId, onClose }: { runId: string; onClose: () => void }) {
  const [d, setD] = useState<RouteRes<"getRun"> | null>(null);
  const [err, setErr] = useState(false);
  const [copied, setCopied] = useState(false);
  const agent = useApp((s) => (d ? s.agents[d.run.agentId] : undefined));
  // Live calls for an active run come from the stream cache.
  const liveCalls = useApp(useShallow((s) => Object.values(s.timelines).flatMap((t) => t.workCards.filter((w) => w.runId === runId).flatMap((w) => w.calls))));
  useEffect(() => {
    setD(null);
    api.getRun({ params: { id: runId } }).then(setD).catch(() => setErr(true));
  }, [runId]);
  const calls = d ? (liveCalls.length > d.toolCalls.length ? liveCalls : d.toolCalls) : [];
  const copy = async () => {
    if (!d) return;
    await navigator.clipboard.writeText(JSON.stringify({ run: d.run, toolCalls: calls.map((c) => ({ name: c.name, summary: c.summary, status: c.status, startedAt: c.startedAt, endedAt: c.endedAt })) }, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <>
      <PanelHead title="Work" onClose={onClose} back />
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {err && <p className="text-sm text-muted">Couldn't load this run.</p>}
        {!d && !err && <Spinner />}
        {d && (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              {agent && <Avatar name={agent.name} avatar={agent.avatar} />}
              <span className="font-medium text-text">{agent?.name}</span>
              <span className="text-sm text-muted">· {d.run.status.replace("_", " ")}</span>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-subtle">Took</dt>
              <dd className="text-text">{d.run.endedAt ? dur(new Date(d.run.endedAt).getTime() - new Date(d.run.startedAt).getTime()) : "Still running"}</dd>
              <dt className="text-subtle">Cost</dt>
              <dd className="text-text">
                {usd(d.run.usage.usd)} <span className="text-subtle">· {Math.round(d.run.usage.inputTokens / 1000)}k in, {Math.round(d.run.usage.outputTokens / 1000)}k out</span>
              </dd>
              <dt className="text-subtle">Autonomy</dt>
              <dd className="text-text">{d.run.autonomy.replace("_", " ")}</dd>
              {d.run.tainted && (
                <>
                  <dt className="text-subtle">Untrusted</dt>
                  <dd className="text-text">Read third-party content</dd>
                </>
              )}
              <dt className="text-subtle">Config</dt>
              <dd className="font-mono text-xs text-muted">v{d.run.configVersion}</dd>
            </dl>
            <div>
              <p className="mb-1 text-xs text-subtle">Models</p>
              {d.run.modelsUsed.map((m, i) => (
                <p key={i} className="text-sm">
                  <span className="font-mono text-text">{m.model}</span> <span className="text-subtle">· turn {m.turn}</span>
                  {m.reason && <span className="block text-xs text-waiting-text">Fallback: {m.reason}</span>}
                </p>
              ))}
            </div>
            <div>
              <p className="mb-1 text-xs text-subtle">Steps · {calls.length}</p>
              <div className="card overflow-hidden">
                {calls.length === 0 ? <p className="p-3 text-sm text-subtle">No tool calls.</p> : calls.map((c) => <CallLine key={c.id} call={c} />)}
              </div>
            </div>
            {d.run.error && <p className="text-sm text-danger-text">{d.run.error}</p>}
            <Button variant="secondary" size="sm" icon={<Copy size={14} strokeWidth={1.75} />} onClick={() => void copy()}>
              {copied ? "Copied" : "Copy run details"}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

// ---- Child conversation ----------------------------------------------------------------------

function ChildConversation({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const [v, setV] = useState<ConversationView | null>(null);
  const [err, setErr] = useState(false);
  const [text, setText] = useState("");
  const [sent, setSent] = useState<string[]>([]);
  useEffect(() => {
    setV(null);
    setSent([]);
    callGap("getConversation", { params: { id: conversationId } }).then(setV).catch(() => setErr(true));
  }, [conversationId]);
  const send = async () => {
    const t = text.trim();
    if (!t || !v?.activeRunId) return;
    setText("");
    setSent([...sent, t]);
    await api.answerChildQuestion({ params: { id: v.activeRunId }, body: { text: t } }).catch(() => undefined);
  };
  return (
    <>
      <PanelHead title={v ? <span className="font-mono text-sm">{v.title}</span> : "Conversation"} onClose={onClose} back />
      {err && <p className="p-4 text-sm text-muted">This conversation isn't available.</p>}
      {!v && !err && (
        <div className="p-4">
          <Spinner />
        </div>
      )}
      {v && (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            <StreamScroller channelKey={conversationId} itemCount={v.posts.length + sent.length}>
              {v.posts.length === 0 && sent.length === 0 && <QuietNote>{v.activeRunId ? "Working. Nothing posted yet." : "Nothing posted."}</QuietNote>}
              {v.posts.map((p) => (
                <div key={p.id}>
                  {p.kind === "user" ? (
                    <UserMessage post={p} />
                  ) : p.kind === "system" ? (
                    <QuietNote>{p.text}</QuietNote>
                  ) : (
                    <div>
                      <AgentHeader agentId={p.authorAgentId} label={p.authorLabel} at={p.createdAt} tainted={p.tainted} />
                      <Markdown text={p.text} className="text-base text-text" />
                    </div>
                  )}
                </div>
              ))}
              {sent.map((s, i) => (
                <div key={`sent-${i}`}>
                  <UserMessage post={{ text: s, createdAt: new Date().toISOString() }} />
                </div>
              ))}
            </StreamScroller>
          </div>
          <div className="shrink-0 border-t border-subtle p-3">
            {v.activeRunId ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
                className="flex gap-2"
              >
                <input className="input" placeholder="Message this agent" value={text} onChange={(e) => setText(e.target.value)} />
                <Button type="submit" variant="primary" disabled={!text.trim()}>
                  Send
                </Button>
              </form>
            ) : (
              <p className="text-xs text-subtle">This work has finished. Read only.</p>
            )}
          </div>
        </>
      )}
    </>
  );
}
