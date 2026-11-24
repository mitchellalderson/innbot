import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, Shield, SquareArrowOutUpRight } from "lucide-react";
import type { Post } from "@innbot/shared";
import { useApp } from "../../store/app";
import { loadPeople, usePeople } from "../../store/people";
import { openPanel } from "../../store/ui";
import { agentLabel, clockTime, dur } from "../../lib/format";
import { Avatar, Tooltip, cx } from "../ui";
import { Markdown } from "../Markdown";
import { useStream } from "./Stream";
import { FileChipRow, type FileAttachment } from "../FileChips";

const CLAMP_PX = 24 * 24; // ~24 lines of 16/24 text

export function ShieldMark() {
  return (
    <Tooltip text="Written after reading untrusted content, such as web pages or another agent's output.">
      <span tabIndex={0} aria-label="Written after reading untrusted content" className="inline-flex text-subtle">
        <Shield size={14} strokeWidth={1.75} />
      </span>
    </Tooltip>
  );
}

export function AgentHeader({ agentId, label, at, tainted, extra }: { agentId: string | null; label?: string | null; at?: string; tainted?: boolean; extra?: React.ReactNode }) {
  // Another person's agent in a shared channel isn't in my list: its channel lists its name.
  const agent = useApp((s) =>
    agentId ? (s.agents[agentId] ?? Object.values(s.channels).flatMap((c) => c.agentDirectory ?? []).find((a) => a.id === agentId)) : undefined,
  );
  const name = label ?? (agent ? agentLabel(agent) : "Agent");
  return (
    <div className="mb-1 flex items-center gap-2">
      <Avatar name={name} avatar={agent?.avatar} />
      <span className={cx("font-medium text-text", label?.includes("/") && "font-mono text-sm")}>{name}</span>
      {tainted && <ShieldMark />}
      {at && <span className="text-xs text-subtle">{clockTime(at)}</span>}
      {extra}
    </div>
  );
}

/** Clamps long bodies with a fade-free "Show more" that keeps the clicked text in place. */
export function Clamp({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const { keep } = useStream();
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > CLAMP_PX + 48);
  }, [children]);
  return (
    <div>
      <div ref={ref} style={long && !open ? { maxHeight: CLAMP_PX, overflow: "hidden" } : undefined}>
        {children}
      </div>
      {long && (
        <button
          type="button"
          className="mt-1 text-sm text-link hover:underline touch:-mb-2 touch:py-2"
          onClick={(e) => {
            keep(e.currentTarget);
            setOpen(!open);
          }}
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/**
 * The model's thinking, folded behind a chevron (§8.2). While the model thinks, "Thinking" pulses
 * and, when opened, the text grows live and stays scrolled to its newest line. Afterwards it is
 * "Thought for Ns" and opens the reasoning saved with the reply.
 */
export function ThoughtFor({ ms, runId, live, saved }: { ms: number | null; runId: string | null; live?: string; saved?: string | null }) {
  const kept = useApp((s) => (runId ? s.reasoning[runId] : undefined));
  const show = useApp((s) => s.boot?.settings.showReasoning ?? true);
  const [open, setOpen] = useState(false);
  const { keep } = useStream();
  const box = useRef<HTMLDivElement>(null);
  const text = live ?? saved ?? kept;
  const thinking = live != null && !ms;
  useLayoutEffect(() => {
    if (thinking && open && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text, thinking, open]);
  if (!show || (!ms && !live)) return null;
  return (
    <div className="mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => {
          keep(e.currentTarget);
          setOpen(!open);
        }}
        className="inline-flex items-center gap-1 rounded-sm text-sm text-subtle hover:text-text touch:-my-2 touch:py-2"
      >
        <ChevronRight size={14} strokeWidth={1.75} className={cx("transition-transform duration-base", open && "rotate-90")} />
        {thinking ? <span className="thinking-pulse">Thinking</span> : `Thought for ${dur(ms ?? 0)}`}
      </button>
      {open && (
        <div ref={box} className="mt-1 max-h-[288px] overflow-y-auto border-l-2 border-subtle pl-3 text-sm text-muted fade-in">
          {text ? <p className="whitespace-pre-wrap">{text}</p> : <p className="text-subtle">No reasoning was kept for this reply.</p>}
        </div>
      )}
    </div>
  );
}

/** In a channel with several people, who wrote a message (nothing for your own). */
function PersonName({ userId }: { userId: string | null | undefined }) {
  const me = useApp((s) => s.boot?.account?.userId);
  const person = usePeople((s) => (userId ? s.byId[userId] : undefined));
  useEffect(() => {
    if (userId && userId !== me && !person) void loadPeople();
  }, [userId, me, person]);
  if (!userId || userId === me) return null;
  return <p className="mb-1 text-sm font-medium text-text">{person?.name ?? "A teammate"}</p>;
}

export function UserMessage({ post, files, failed, sending, onRetry, onEdit }: { post: Pick<Post, "text" | "createdAt"> & { authorUserId?: string | null }; files?: FileAttachment[]; failed?: boolean; sending?: boolean; onRetry?: () => void; onEdit?: () => void }) {
  const fileList = files ?? (("attachments" in post ? (post as Post).attachments : []).filter((a): a is FileAttachment => a.type === "file"));
  return (
    <div className={cx("-mx-6 rounded-lg bg-surface-1 px-6 py-3 max-md:-mx-4 max-md:px-4", sending && "opacity-70")}>
      <PersonName userId={post.authorUserId} />
      {post.text && (
        <div className="whitespace-pre-wrap break-words text-md text-text">
          <Markdown text={post.text} />
        </div>
      )}
      <FileChipRow files={fileList} live={!sending && !failed} className={post.text ? "mt-2" : ""} />
      {failed && (
        <p className="mt-1 text-sm text-danger-text">
          Not sent ·{" "}
          <button type="button" className="underline-offset-2 hover:underline" onClick={onRetry}>
            Retry
          </button>
          {onEdit && (
            <>
              {" · "}
              <button type="button" className="underline-offset-2 hover:underline" onClick={onEdit}>
                Edit
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}

export function AgentMessage({ post, topic, children }: { post: Post; topic?: boolean; children?: React.ReactNode }) {
  return (
    <div>
      <AgentHeader
        agentId={post.authorAgentId}
        label={post.authorLabel}
        at={post.createdAt}
        tainted={post.tainted}
        extra={
          topic && post.runId ? (
            <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={() => openPanel({ kind: "run", runId: post.runId! })}>
              <SquareArrowOutUpRight size={14} strokeWidth={1.75} />
              See work
            </button>
          ) : null
        }
      />
      {!topic && <ThoughtFor ms={post.reasoningMs} runId={post.runId} saved={post.reasoning} />}
      {post.text && (
        <Clamp>
          <Markdown text={post.text} className="text-md text-text" />
        </Clamp>
      )}
      {children}
    </div>
  );
}

/** Close markers a half-streamed reply has opened, so it never shows broken formatting. */
function balance(text: string): string {
  let t = text;
  if (((t.match(/```/g) ?? []).length) % 2 === 1) return `${t}\n\`\`\``;
  const outside = t.replace(/`[^`]*`/g, "");
  if ((outside.match(/\*\*/g) ?? []).length % 2 === 1) t += "**";
  if ((t.replace(/```[\s\S]*?```/g, "").match(/`/g) ?? []).length % 2 === 1) t += "`";
  return t;
}

export function StreamingMessage({ agentId, text, reasoning, topic }: { agentId: string | null; text: string; reasoning: string; topic?: boolean }) {
  return (
    <div>
      <AgentHeader agentId={agentId} />
      {!topic && reasoning && <ThoughtFor ms={null} runId={null} live={reasoning} />}
      {text && (
        <div data-streaming="true">
          <Markdown text={balance(text)} caret className="text-md text-text" />
        </div>
      )}
    </div>
  );
}

export function QuietNote({ children }: { children: React.ReactNode }) {
  return <p className="text-center text-xs text-subtle">{children}</p>;
}

export function SessionDivider({ post }: { post: Post }) {
  const [reason, ...rest] = post.text.split("\n");
  const summary = rest.join("\n").trim();
  const [open, setOpen] = useState(false);
  const { keep } = useStream();
  return (
    <div>
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
        <button
          type="button"
          disabled={!summary}
          onClick={(e) => {
            keep(e.currentTarget);
            setOpen(!open);
          }}
          className="text-xs text-subtle enabled:hover:text-text disabled:cursor-default"
          aria-expanded={summary ? open : undefined}
        >
          {reason}
        </button>
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
      </div>
      {open && summary && <p className="mx-auto mt-2 max-w-[560px] whitespace-pre-line text-left text-sm text-muted fade-in">{summary}</p>}
    </div>
  );
}
