// Conversation header. Topic channels (§9): members lead-first and starred, + Agent, routines
// posting here, folder, settings. DMs/Home: the agent with its status.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Folder, Hash, PanelRight, Plus, Repeat, Settings2, Star } from "lucide-react";
import type { Channel } from "@innbot/shared";
import { api } from "../lib/api";
import { useApp } from "../store/app";
import { agentLabel, tokens } from "../lib/format";
import { useUI } from "../store/ui";
import { Avatar, Button, Dialog, Field, IconButton, STATUS_WORD, Select, Status, Toggle, Tooltip, cx } from "./ui";
import { toast } from "./Toasts";
import { ChannelPeople } from "./ChannelPeople";
import { MenuButton } from "./Sidebar";
import { usePhone } from "../lib/useWidth";

/**
 * How much of the model's context the current topic uses, against that model's own window (spec
 * §13 lesson: never one fixed limit). Words and a bar, amber near the limit.
 */
function ContextMeter({ channel }: { channel: Channel }) {
  const c = channel.context;
  if (!c) return null;
  const pct = Math.min(100, Math.round((c.used / c.limit) * 100));
  const high = pct >= 80;
  return (
    <Tooltip
      side="bottom"
      text={`This topic uses ${c.used.toLocaleString()} of ${c.limit.toLocaleString()} tokens of context. Near the limit, older turns are summarised. New topic starts fresh.`}
    >
      <span tabIndex={0} className="inline-flex items-center gap-2 text-sm text-muted" aria-label={`Context ${pct}% used`}>
        <span className="relative h-1 w-12 overflow-hidden rounded-full bg-surface-3" aria-hidden>
          <span className={cx("absolute inset-y-0 left-0 rounded-full", high ? "bg-waiting" : "bg-accent")} style={{ width: `${Math.max(pct, 2)}%` }} />
        </span>
        <span className={cx("whitespace-nowrap tabular-nums", high && "text-waiting-text")}>
          {tokens(c.used)} of {tokens(c.limit)}
        </span>
      </span>
    </Tooltip>
  );
}

export function ChannelHeader({ channel, wide }: { channel: Channel; wide: boolean }) {
  const agents = useApp((s) => s.agents);
  const [settings, setSettings] = useState(false);
  const phone = usePhone();
  const togglePanel = () => {
    if (wide) useUI.setState((s) => ({ panelOpen: !s.panelOpen, panel: { kind: "info" } }));
    else useUI.setState({ panel: { kind: "info" }, infoOverlay: true });
  };

  if (channel.kind !== "topic") {
    const a = agents[channel.agentId ?? ""];
    return (
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-subtle px-4 touch:px-1">
        {phone && <MenuButton />}
        {channel.kind === "home" ? <span className="font-medium text-text">Home</span> : null}
        {a && channel.kind !== "home" && <Avatar name={a.name} avatar={a.avatar} />}
        {a && channel.kind !== "home" && <span className="min-w-0 truncate font-medium text-text">{a.name}</span>}
        {a && <Status status={a.status} className="shrink-0 text-sm" />}
        <div className="ml-auto flex shrink-0 items-center gap-3 touch:gap-1">
          {!phone && <ContextMeter channel={channel} />}
          <IconButton label={phone ? "Details" : "Side panel (⌘⌥I)"} onClick={togglePanel}>
            <PanelRight size={16} strokeWidth={1.5} />
          </IconButton>
        </div>
      </header>
    );
  }

  const members = [...channel.memberAgentIds].sort((x, y) => (x === channel.leadAgentId ? -1 : y === channel.leadAgentId ? 1 : 0));
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-subtle px-4 touch:gap-1 touch:px-1">
      {phone && <MenuButton />}
      <div className="flex min-w-0 items-center gap-1">
        <Hash size={16} strokeWidth={1.5} className="text-subtle" />
        <span className="truncate font-medium text-text">{channel.slug}</span>
        {channel.archived && <span className="text-sm text-subtle">· Archived</span>}
      </div>
      <div className="flex items-center -space-x-1 max-lg:hidden">
        {members.slice(0, 6).map((id) => {
          const own = agents[id];
          const other = own ? null : channel.agentDirectory?.find((x) => x.id === id);
          const a = own ?? (other ? { ...other, status: "idle" as const } : null);
          if (!a) return null;
          const lead = id === channel.leadAgentId;
          return (
            <Tooltip key={id} text={`${agentLabel(a)}${lead ? " · lead" : ""} · ${STATUS_WORD[a.status]}`} side="bottom">
              <span tabIndex={0} className="relative inline-flex rounded-full ring-2 ring-[var(--bg)]" aria-label={`${a.name}${lead ? ", lead" : ""}`}>
                <Avatar name={a.name} avatar={a.avatar} size={22} />
                {lead && (
                  <span className="absolute -right-1 -top-1 inline-flex rounded-full bg-bg p-px text-waiting-text">
                    <Star size={10} strokeWidth={2} />
                  </span>
                )}
              </span>
            </Tooltip>
          );
        })}
        {members.length > 6 && <span className="pl-2 text-xs text-subtle">+{members.length - 6}</span>}
      </div>
      <AddAgents channel={channel} />
      <ChannelPeople channel={channel} />
      <div className="ml-auto hidden items-center gap-3 text-sm text-muted lg:flex">
        <ContextMeter channel={channel} />
        {channel.routineCount > 0 && (
          <span className="inline-flex items-center gap-1" title="Routines posting here">
            <Repeat size={14} strokeWidth={1.75} /> {channel.routineCount}
          </span>
        )}
        {channel.workingFolder && (
          <span className="inline-flex max-w-[180px] items-center gap-1 truncate font-mono text-xs" title={channel.workingFolder}>
            <Folder size={14} strokeWidth={1.75} /> {channel.workingFolder}
          </span>
        )}
      </div>
      <div className={cx("flex items-center gap-1", "lg:ml-0", "ml-auto")}>
        {/* A team channel's settings are for admins; older servers don't send canEdit. */}
        {channel.canEdit !== false && (
          <IconButton label="Channel settings" onClick={() => setSettings(true)}>
            <Settings2 size={16} strokeWidth={1.5} />
          </IconButton>
        )}
        <IconButton label={phone ? "Details" : "Side panel (⌘⌥I)"} onClick={togglePanel}>
          <PanelRight size={16} strokeWidth={1.5} />
        </IconButton>
      </div>
      {settings && <ChannelSettings channel={channel} onClose={() => setSettings(false)} />}
    </header>
  );
}

/** + Agent: a searchable checklist with Select all and bulk add (§9). */
/** Pick several agents (or Select all) and add them in one go. In the header and the channel panel. */
export function AddAgents({ channel, label = "Agent" }: { channel: Channel; label?: string }) {
  const agents = useApp((s) => s.agents);
  const order = useApp((s) => s.agentOrder);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const candidates = order.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a && !a.archived && !channel.memberAgentIds.includes(a.id));
  const shown = candidates.filter((a) => a.name.toLowerCase().includes(q.toLowerCase()) || a.slug.includes(q.toLowerCase()));
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const allOn = shown.length > 0 && shown.every((a) => picked.includes(a.id));
  const add = async () => {
    setBusy(true);
    try {
      const c = await api.addMembers({ params: { id: channel.id }, body: { agentIds: picked } });
      useApp.setState((s) => ({ channels: { ...s.channels, [c.id]: c } }));
      toast({ kind: "done", text: picked.length === 1 ? `Added ${agents[picked[0]!]?.name ?? "the agent"}` : `Added ${picked.length} agents` });
      setPicked([]);
      setQ("");
      setOpen(false);
    } catch {
      toast({ kind: "error", text: "Couldn't add agents." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="btn btn-ghost btn-sm"
        aria-expanded={open}
        onClick={() => {
          const r = btn.current?.getBoundingClientRect();
          if (r) setPos({ x: r.left, y: r.bottom + 4 });
          setOpen(!open);
        }}
      >
        <Plus size={14} strokeWidth={1.75} /> {label}
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
            className="fixed z-dropdown w-[min(280px,calc(100vw-32px))] rounded-lg border border-subtle bg-surface-2 p-2 fade-in"
            style={{ left: Math.max(16, Math.min(pos.x, window.innerWidth - 296)), top: pos.y }}
          >
            {candidates.length === 0 ? (
              <p className="p-2 text-sm text-muted">Every agent is already here.</p>
            ) : (
              <>
                <input autoFocus className="input h-[28px] text-sm" placeholder="Search agents" value={q} onChange={(e) => setQ(e.target.value)} />
                <label className="mt-2 flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1 text-sm text-muted hover:bg-surface-3 touch:h-[44px]">
                  <input
                    type="checkbox"
                    className="accent-[var(--accent)]"
                    checked={allOn}
                    onChange={() => setPicked(allOn ? picked.filter((p) => !shown.some((a) => a.id === p)) : [...new Set([...picked, ...shown.map((a) => a.id)])])}
                  />
                  Select all
                </label>
                <div className="max-h-[220px] overflow-y-auto">
                  {shown.map((a) => (
                    <label key={a.id} className="flex h-row cursor-pointer items-center gap-2 rounded-sm px-1 hover:bg-surface-3 touch:h-[44px]">
                      <input
                        type="checkbox"
                        className="accent-[var(--accent)]"
                        checked={picked.includes(a.id)}
                        onChange={() => setPicked(picked.includes(a.id) ? picked.filter((x) => x !== a.id) : [...picked, a.id])}
                      />
                      <Avatar name={a.name} avatar={a.avatar} />
                      <span className="text-text">{a.name}</span>
                    </label>
                  ))}
                </div>
                <Button variant="primary" size="sm" className="mt-2 w-full" disabled={!picked.length} loading={busy} onClick={() => void add()}>
                  {picked.length ? `Add ${picked.length}` : "Add"}
                </Button>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

function ChannelSettings({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const agents = useApp((s) => s.agents);
  const [title, setTitle] = useState(channel.title);
  const [instructions, setInstructions] = useState(channel.instructions ?? "");
  const [lead, setLead] = useState(channel.leadAgentId ?? "");
  const [wakes, setWakes] = useState(channel.agentWakes);
  const [mode, setMode] = useState<"one" | "every">(channel.replyMode ?? (channel.letAgentsDecide ? "every" : "one"));
  const [rule, setRule] = useState(channel.replyRule ?? "");
  const [folder, setFolder] = useState(channel.workingFolder ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const save = async (extra: { archived?: boolean } = {}) => {
    setBusy(true);
    setErr(null);
    try {
      const c = await api.updateChannel({
        params: { id: channel.id },
        body: { title, instructions: instructions || null, leadAgentId: lead || undefined, agentWakes: wakes, replyMode: mode, replyRule: rule.trim() || null, workingFolder: folder || null, ...extra },
      });
      useApp.setState((s) => ({ channels: { ...s.channels, [c.id]: c } }));
      onClose();
    } catch {
      setErr("Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`#${channel.slug} settings`}
      onClose={onClose}
      width={520}
      footer={
        <>
          {err && <p className="mr-auto text-sm text-danger-text">{err}</p>}
          <Button variant="ghost" className="mr-auto text-danger-text" onClick={() => setConfirmArchive(true)}>
            {channel.archived ? "Restore" : "Archive"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-text">
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Instructions" help="Every member reads these before answering here.">
          <textarea className="input min-h-[72px]" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        <Field label="Who replies" help="When nobody is @mentioned, agents reply to messages that fit their role. Tagged agents always reply.">
          <Select
            value={mode}
            onChange={setMode}
            options={[
              { value: "one", label: "One agent, the most relevant" },
              { value: "every", label: "Every relevant agent, up to 3" },
            ]}
          />
        </Field>
        <Field label="Reply rule" help="Optional. Agents reply only to messages that meet it, as well as fitting their role. @mentions always get a reply.">
          <textarea
            className="input min-h-[56px]"
            maxLength={500}
            placeholder="Reply to bug reports and anything mentioning a competitor"
            value={rule}
            onChange={(e) => setRule(e.target.value)}
          />
        </Field>
        <Field label="Lead" help={rule.trim() ? "Wins ties. With a rule, nobody replies to messages outside it." : "Wins ties, and answers if choosing who replies fails."}>
          <Select
            value={lead}
            onChange={setLead}
            options={channel.memberAgentIds.map((id) => ({ value: id, label: agents[id]?.name ?? id }))}
          />
        </Field>
        <Toggle
          checked={wakes}
          onChange={setWakes}
          label="Agents can wake each other"
          note={
            wakes
              ? "An agent's @mention wakes another. At most 3 wakes per pair an hour and 20 a day in this channel; then wakes are blocked and noted."
              : "Only your messages wake agents. @mentions between agents are noted, not delivered."
          }
          noteWarn={wakes}
        />
        <Field label="Working folder" help="Where file tools start for this channel.">
          <input className="input font-mono text-sm" placeholder="~/projects/launch" value={folder} onChange={(e) => setFolder(e.target.value)} />
        </Field>
      </div>
      {confirmArchive && (
        <Dialog
          title={channel.archived ? `Restore #${channel.slug}?` : `Archive #${channel.slug}?`}
          onClose={() => setConfirmArchive(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmArchive(false)}>
                Cancel
              </Button>
              <Button variant={channel.archived ? "primary" : "danger"} loading={busy} onClick={() => void save({ archived: !channel.archived })}>
                {channel.archived ? "Restore" : "Archive"}
              </Button>
            </>
          }
        >
          {channel.archived
            ? "It comes back to the sidebar. Routines posting here resume."
            : `Hides it from the sidebar. ${channel.routineCount ? `${channel.routineCount} routines post here and will pause.` : "No routines post here."} You can restore it later.`}
        </Dialog>
      )}
    </Dialog>
  );
}
