// Composer (§8.5, DESIGN §6.11): Enter sends, Shift+Enter newline, `@` completion,
// queued-while-working hint, Stop, offline state.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, AtSign, Square } from "lucide-react";
import type { Channel } from "@innbot/shared";
import { sendMessage, useApp } from "../store/app";
import { api } from "../lib/api";
import { Avatar, IconButton, cx } from "./ui";

export function Composer({
  channel,
  working,
  activeRunIds,
  draft,
  onDraftTaken,
  workingNames,
}: {
  channel: Channel;
  working: boolean;
  activeRunIds: string[];
  draft?: string | null;
  onDraftTaken?: () => void;
  /** Names of the agents currently working here, for the queued-message hint. */
  workingNames?: string[];
}) {
  const agents = useApp((s) => s.agents);
  const order = useApp((s) => s.agentOrder);
  const conn = useApp((s) => s.conn);
  const [text, setText] = useState("");
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const offline = conn !== "online";

  // Per-channel draft, kept for the session.
  const drafts = useRef<Record<string, string>>({});
  useEffect(() => {
    setText(drafts.current[channel.id] ?? "");
    setMention(null);
    ta.current?.focus();
  }, [channel.id]);
  useEffect(() => {
    drafts.current[channel.id] = text;
  }, [text, channel.id]);
  useEffect(() => {
    if (draft) {
      setText(draft);
      onDraftTaken?.();
      ta.current?.focus();
    }
  }, [draft, onDraftTaken]);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 24 * 10)}px`;
  }, [text]);

  const target = channel.kind === "topic" ? `#${channel.slug}` : (agents[channel.agentId ?? ""]?.name ?? channel.title);
  const ownerName = channel.kind === "topic" ? (agents[channel.leadAgentId ?? ""]?.name ?? "The lead") : (agents[channel.agentId ?? ""]?.name ?? "The agent");

  const options = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const all = order.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a && !a.archived);
    const match = all.filter((a) => a.slug.startsWith(q) || a.name.toLowerCase().startsWith(q));
    const members = match.filter((a) => channel.memberAgentIds.includes(a.id));
    const others = match.filter((a) => !channel.memberAgentIds.includes(a.id));
    return [...members.map((a) => ({ a, member: true })), ...others.map((a) => ({ a, member: false }))].slice(0, 8);
  }, [mention, agents, order, channel.memberAgentIds]);

  const updateMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = /(^|\s)@([a-z0-9-]*)$/i.exec(before);
    if (m) {
      setMention({ start: caret - (m[2]?.length ?? 0) - 1, query: m[2] ?? "" });
      setActive(0);
    } else setMention(null);
  };

  const pick = (slug: string) => {
    if (!mention) return;
    const caret = ta.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${slug} ${text.slice(caret)}`;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      const pos = mention.start + slug.length + 2;
      ta.current?.setSelectionRange(pos, pos);
      ta.current?.focus();
    });
  };

  const send = () => {
    const t = text.trim();
    if (!t || offline) return;
    setText("");
    drafts.current[channel.id] = "";
    void sendMessage(channel.id, t).catch(() => undefined);
  };

  const stop = () => {
    for (const id of activeRunIds) void api.stopRun({ params: { id } });
  };

  const hint = offline
    ? "Reconnecting…"
    : working
      ? `${workingNames?.length ? workingNames.join(" and ") : ownerName} will read this at ${workingNames && workingNames.length > 1 ? "their" : "its"} next step. Stop ends the run.`
      : null;

  return (
    <div className="relative">
      {mention && options.length > 0 && (
        <div role="listbox" aria-label="Mention an agent" className="absolute bottom-full left-0 z-dropdown mb-2 w-[280px] rounded-lg border border-subtle bg-surface-2 p-1 fade-in">
          {options.map((o, i) => (
            <button
              key={o.a.id}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o.a.slug);
              }}
              className={cx("flex h-[28px] w-full items-center gap-2 rounded-sm px-2 text-left", i === active && "bg-surface-3")}
            >
              <Avatar name={o.a.name} avatar={o.a.avatar} size={16} />
              <span className="text-text">{o.a.name}</span>
              <span className="font-mono text-xs text-subtle">@{o.a.slug}</span>
              {!o.member && channel.kind === "topic" && <span className="ml-auto text-xs text-subtle">will join</span>}
            </button>
          ))}
        </div>
      )}
      <div className="rounded-lg border border-strong bg-surface-1 p-3 focus-within:border-focus focus-within:ring-1 focus-within:ring-focus">
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={`Message ${target}`}
          aria-label={`Message ${target}`}
          onChange={(e) => {
            setText(e.target.value);
            updateMention(e.target.value, e.target.selectionStart);
          }}
          onClick={(e) => updateMention(text, e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (mention && options.length) {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((active + 1) % options.length); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((active - 1 + options.length) % options.length); return; }
              if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(options[active]!.a.slug); return; }
              if (e.key === "Escape") { e.preventDefault(); setMention(null); return; }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              send();
            }
          }}
          className="block max-h-[240px] w-full resize-none bg-transparent text-md text-text outline-none placeholder:text-subtle"
        />
        <div className="mt-2 flex items-center gap-1">
          <IconButton
            label="Mention an agent"
            onClick={() => {
              const el = ta.current;
              const caret = el?.selectionStart ?? text.length;
              const pre = text.slice(0, caret);
              const ins = pre && !/\s$/.test(pre) ? " @" : "@";
              const next = pre + ins + text.slice(caret);
              setText(next);
              setMention({ start: caret + ins.length - 1, query: "" });
              requestAnimationFrame(() => {
                el?.focus();
                el?.setSelectionRange(caret + ins.length, caret + ins.length);
              });
            }}
          >
            <AtSign size={20} strokeWidth={1.5} />
          </IconButton>
          <div className="ml-auto flex items-center gap-2">
            {working && (
              <button type="button" onClick={stop} className="btn btn-secondary btn-sm" aria-label="Stop the run">
                <Square size={14} strokeWidth={1.75} />
                Stop
              </button>
            )}
            <button
              type="button"
              onClick={send}
              disabled={!text.trim() || offline}
              aria-label="Send"
              className="inline-flex h-[28px] w-[28px] items-center justify-center rounded-md bg-accent text-on-accent transition-colors duration-fast hover:bg-accent-hover active:bg-accent-pressed disabled:bg-surface-3 disabled:text-disabled"
            >
              <ArrowUp size={16} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
      <p className={cx("h-5 pt-1 text-xs", offline ? "text-waiting-text" : "text-subtle")} aria-live="polite">
        {hint}
      </p>
    </div>
  );
}
