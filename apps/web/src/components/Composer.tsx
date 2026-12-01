// Composer (§8.5, DESIGN §6.11): Enter sends, Shift+Enter newline, `@` completion,
// queued-while-working hint, Stop, offline state. Files: paperclip, paste images, chips with
// upload progress; Send waits for uploads in flight (drop is handled by the conversation).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, AtSign, Paperclip, Square } from "lucide-react";
import type { Channel } from "@innbot/shared";
import { sendMessage, useApp } from "../store/app";
import { api } from "../lib/api";
import { Avatar, IconButton, Spinner, Tooltip, cx } from "./ui";
import { addFiles, chipsFor, clearChips, removeChip, retryChip, useUploads } from "../lib/files";
import { chipSummary, type Chip } from "../lib/fileChips";
import { ComposerChip, type FileAttachment } from "./FileChips";
import { loadPeople, usePeople } from "../store/people";
import { mentionOptions } from "../lib/mentions";

/** Touch-first device (no hover): Return inserts a newline instead of sending. */
function touchFirst() {
  return typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
}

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
  const people = usePeople((s) => s.people);
  const [text, setText] = useState("");
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const offline = conn !== "online";
  const chips = useUploads((s) => chipsFor(s, channel.id));
  const files = chipSummary(chips);
  /** Send was pressed while files were still uploading. */
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    void loadPeople();
  }, []);

  // Per-channel draft, kept for the session.
  const drafts = useRef<Record<string, string>>({});
  useEffect(() => {
    setText(drafts.current[channel.id] ?? "");
    setMention(null);
    setWaiting(false);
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
    const all = order.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a);
    return mentionOptions(mention.query, all, channel.memberAgentIds, people ?? [], channel.memberUserIds ?? []);
  }, [mention, agents, order, channel.memberAgentIds, channel.memberUserIds, people]);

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

  const deliver = (t: string, done: Chip[]) => {
    const attached: FileAttachment[] = done
      .filter((c) => c.status === "done" && c.file)
      .map((c) => ({ type: "file", fileId: c.file!.id, name: c.file!.name, mime: c.file!.mime, size: c.file!.size, kind: c.file!.kind }));
    setText("");
    drafts.current[channel.id] = "";
    clearChips(channel.id);
    void sendMessage(channel.id, t, undefined, attached.length ? attached : undefined).catch(() => undefined);
  };

  const send = () => {
    const t = text.trim();
    if ((!t && !chips.length) || offline || files.blocked) return;
    if (files.busy) {
      setWaiting(true);
      return;
    }
    deliver(t, chips);
  };

  // Send once the last upload lands; an upload that fails cancels the wait.
  useEffect(() => {
    if (!waiting || files.busy) return;
    setWaiting(false);
    if (!files.blocked && !offline) deliver(text.trim(), chips);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, files.busy]);

  const stop = () => {
    for (const id of activeRunIds) void api.stopRun({ params: { id } });
  };

  const hint = offline
    ? "Reconnecting…"
    : waiting
      ? "Sends when the uploads finish."
      : files.blocked
        ? "Remove or retry the files that didn't upload."
        : working
      ? `${workingNames?.length ? workingNames.join(" and ") : ownerName} will read this at ${workingNames && workingNames.length > 1 ? "their" : "its"} next step. Stop ends the run.`
      : null;

  return (
    <div className="relative">
      {mention && options.length > 0 && (
        <div
          role="listbox"
          aria-label="Mention someone"
          className="absolute bottom-full left-0 z-dropdown mb-2 flex max-h-[296px] w-[min(360px,100%)] flex-col gap-0.5 overflow-y-auto rounded-lg border border-subtle bg-surface-2 p-1.5 fade-in"
        >
          {options.map((o, i) => (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              // Keep focus in the textarea with a mouse; a tap picks on click.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o.handle)}
              // One line per row: long names and handles truncate instead of wrapping.
              className={cx("flex h-10 w-full shrink-0 items-center gap-3 whitespace-nowrap rounded-md px-3 text-left touch:h-[44px]", i === active && "bg-surface-3")}
            >
              {o.kind === "agent" ? (
                <Avatar name={o.agent.name} avatar={o.agent.avatar} size={18} />
              ) : (
                <Avatar name={o.person.name} avatar={{ seed: o.person.handle, color: "var(--text-muted)" }} size={18} />
              )}
              <span className="min-w-0 shrink truncate text-base text-text">{o.kind === "agent" ? o.agent.name : o.person.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-subtle">@{o.handle}</span>
              {o.kind === "person" && <span className="shrink-0 text-xs text-subtle">gets notified</span>}
              {o.kind === "agent" && !o.member && channel.kind === "topic" && <span className="shrink-0 text-xs text-subtle">will join</span>}
            </button>
          ))}
        </div>
      )}
      <div className="rounded-lg border border-strong bg-surface-1 p-3 focus-within:border-focus focus-within:ring-1 focus-within:ring-focus touch:px-2 touch:pb-1 touch:pt-3">
        {chips.length > 0 && (
          <div className="mb-2 flex max-h-[136px] flex-wrap gap-2 overflow-y-auto" aria-label="Attached files">
            {chips.map((c) => (
              <ComposerChip key={c.key} chip={c} onRemove={() => removeChip(channel.id, c.key)} onRetry={() => retryChip(channel.id, c.key)} />
            ))}
          </div>
        )}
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
          onPaste={(e) => {
            const images = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
            if (!images.length) return;
            e.preventDefault();
            addFiles(channel.id, images);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (mention && options.length) {
              if (e.key === "ArrowDown") { e.preventDefault(); setActive((active + 1) % options.length); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive((active - 1 + options.length) % options.length); return; }
              if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(options[active]!.handle); return; }
              if (e.key === "Escape") { e.preventDefault(); setMention(null); return; }
            }
            // Phones have no Shift+Enter: there Return adds a line and the Send button sends.
            if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !touchFirst()) {
              e.preventDefault();
              send();
            }
          }}
          className="block max-h-[240px] w-full resize-none bg-transparent text-md text-text outline-none placeholder:text-subtle touch:max-h-[30dvh] touch:px-1"
        />
        <div className="mt-2 flex items-center gap-1 touch:mt-1 touch:gap-0">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles(channel.id, [...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <Tooltip text="Up to 10 files, 25 MB each">
            <button type="button" aria-label="Attach files" className="icon-btn" onClick={() => picker.current?.click()}>
              <Paperclip size={20} strokeWidth={1.5} />
            </button>
          </Tooltip>
          <IconButton
            label="Mention someone"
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
              disabled={(!text.trim() && !chips.length) || offline || files.blocked}
              aria-label={waiting ? "Sending when uploads finish" : "Send"}
              aria-busy={waiting}
              className="inline-flex h-[28px] w-[28px] items-center justify-center rounded-md bg-accent touch:h-[40px] touch:w-[40px] text-on-accent transition-colors duration-fast hover:bg-accent-hover active:bg-accent-pressed disabled:bg-surface-3 disabled:text-disabled"
            >
              {waiting ? <Spinner size={14} /> : <ArrowUp size={16} strokeWidth={1.75} />}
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
