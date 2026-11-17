import { useState } from "react";
import { ChevronRight, Wrench } from "lucide-react";
import type { ToolCall, WorkCard as WorkCardT } from "@innbot/shared";
import { dur } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { Dot, cx } from "../ui";
import { useStream } from "./Stream";

const FOLD_AT = 6;

export function tally(calls: ToolCall[]) {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([n, k]) => (k > 1 ? `${n} ×${k}` : n))
    .join(" · ");
}

export function WorkCard({ card, running, waiting }: { card: WorkCardT; running: boolean; waiting?: boolean }) {
  const live = running && !waiting && !card.endedAt;
  const paused = !!waiting && !card.endedAt;
  const now = useNow(live);
  const { keep } = useStream();
  const finishedLong = !live && !paused && card.calls.length > FOLD_AT;
  const [folded, setFolded] = useState(finishedLong);
  const [collapsed, setCollapsed] = useState(false);
  const start = Math.min(...card.calls.map((c) => new Date(c.startedAt).getTime()), new Date(card.startedAt).getTime());
  const end = live
    ? now
    : card.endedAt
      ? new Date(card.endedAt).getTime()
      : Math.max(...card.calls.map((c) => new Date(c.endedAt ?? c.startedAt).getTime()));
  const took = dur(Math.max(1000, end - start));
  const showFold = folded && card.calls.length > FOLD_AT;

  return (
    <div className="card overflow-hidden">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={(e) => {
          keep(e.currentTarget);
          setCollapsed(!collapsed);
        }}
        className="flex h-row w-full items-center gap-2 px-3 text-left text-sm text-muted hover:bg-surface-1 touch:h-[44px]"
      >
        {live ? <Dot status="working" /> : paused ? <Dot status="needs_you" /> : <Wrench size={14} strokeWidth={1.75} />}
        <span className={paused ? "text-waiting-text" : undefined}>{live ? `Working · ${took}` : paused ? "Waiting for your approval" : `Worked for ${took}`}</span>
        <span className="text-subtle">· {card.calls.length} {card.calls.length === 1 ? "step" : "steps"}</span>
        <ChevronRight size={14} strokeWidth={1.75} className={cx("ml-auto transition-transform duration-base", !collapsed && "rotate-90")} />
      </button>
      {!collapsed &&
        (showFold ? (
          <button
            type="button"
            onClick={(e) => {
              keep(e.currentTarget);
              setFolded(false);
            }}
            className="block w-full truncate border-t border-subtle px-3 py-1.5 text-left font-mono text-sm text-muted hover:bg-surface-2"
            title="Show every step"
          >
            {tally(card.calls)}
          </button>
        ) : (
          <div className="border-t border-subtle">
            {card.calls.map((c) => (
              <CallLine key={c.id} call={c} />
            ))}
            {finishedLong && (
              <button
                type="button"
                onClick={(e) => {
                  keep(e.currentTarget);
                  setFolded(true);
                }}
                className="block w-full border-t border-subtle px-3 py-1 text-left text-xs text-subtle hover:text-text"
              >
                Fold
              </button>
            )}
          </div>
        ))}
    </div>
  );
}

export function CallLine({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);
  const { keep } = useStream();
  const running = call.status === "running";
  const now = useNow(running);
  const ms = (call.endedAt ? new Date(call.endedAt).getTime() : now) - new Date(call.startedAt).getTime();
  return (
    <div className="border-b border-subtle last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => {
          keep(e.currentTarget);
          setOpen(!open);
        }}
        className="flex h-[28px] w-full items-center gap-2 px-3 text-left font-mono text-sm hover:bg-surface-2 touch:h-[40px]"
      >
        <span className="shrink-0 text-text">{call.name}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{call.summary}</span>
        <CallStatus call={call} ms={ms} />
      </button>
      {open && (
        <pre className="mx-3 mb-2 max-h-[240px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-1 p-2 font-mono text-xs text-muted fade-in">
          {call.output ?? (running ? "Running…" : "No output")}
          {running && <span className="caret" />}
        </pre>
      )}
    </div>
  );
}

function CallStatus({ call, ms }: { call: ToolCall; ms: number }) {
  switch (call.status) {
    case "running":
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 font-sans text-xs text-muted">
          <Dot status="working" size={6} />
          {dur(ms)}
        </span>
      );
    case "error":
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 font-sans text-xs text-danger-text">
          <Dot status="failed" size={6} />
          Failed
        </span>
      );
    case "denied":
      return <span className="shrink-0 font-sans text-xs text-subtle">Denied</span>;
    case "queued":
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 font-sans text-xs text-waiting-text">
          <Dot status="needs_you" size={6} />
          Waiting for you
        </span>
      );
    case "interrupted":
      return <span className="shrink-0 font-sans text-xs text-subtle">Interrupted</span>;
    default:
      return <span className="shrink-0 font-sans text-xs text-subtle">{dur(Math.max(ms, 100)).replace(/^0s$/, "<1s")}</span>;
  }
}
