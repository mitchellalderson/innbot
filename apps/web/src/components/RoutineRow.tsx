import { useEffect, useState } from "react";
import { Ellipsis, Pause, Pencil, Play, Repeat, Trash2, Zap } from "lucide-react";
import type { Routine } from "@innbot/shared";
import { api } from "../lib/api";
import { whenWords } from "../lib/cron";
import { loadRoutines, putRoutine, removeRoutine, useApp } from "../store/app";
import { useUI } from "../store/ui";
import { Avatar, Button, Dialog, Dot, Menu, cx } from "./ui";

function openEditor(routineId: string) {
  useUI.setState({ routineEditor: { routineId } });
}

/** A team agent's routine someone else owns: shown to everyone, changed only by its owner (it runs on their keys). */
const readOnly = (r: Routine) => r.canEdit === false;

function stateLine(r: Routine) {
  if (r.paused) {
    const parts = ["Paused"];
    if (r.pausedReason) parts[0] = `Paused: ${r.pausedReason}`;
    if (r.resumesAt) parts.push(`resumes ${whenWords(new Date(r.resumesAt)).replace(/ \d+:\d+ [AP]M$/, "")}`);
    return (
      <span className="inline-flex items-center gap-1.5 text-waiting-text">
        <Dot status="needs_you" />
        {parts.join(" · ")}
      </span>
    );
  }
  if (r.lastRun?.status === "failed") {
    return (
      <span className="inline-flex items-center gap-1.5 text-danger-text">
        <Dot status="failed" />
        Last run failed
      </span>
    );
  }
  if (r.lastRun?.status === "quiet") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Dot status="idle" />
        Last run quiet
      </span>
    );
  }
  return null;
}

function RoutineMenu({ routine }: { routine: Routine }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      /* the stream and the next load show the real state */
    }
  };

  const doDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteRoutine({ params: { id: routine.id } });
      removeRoutine(routine.id);
      setConfirming(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the routine.");
      setBusy(false);
    }
  };

  return (
    <span className="shrink-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Menu
        trigger={({ toggle, ref }) => (
          <button
            type="button"
            ref={ref}
            aria-label="Routine actions"
            onClick={toggle}
            className="icon-btn opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 touch:-my-3 touch:-mr-2 touch:opacity-100"
          >
            <Ellipsis size={16} strokeWidth={1.5} />
          </button>
        )}
        items={[
          { label: "Run now", icon: <Zap size={14} strokeWidth={1.75} />, onSelect: () => void run(() => api.runRoutineNow({ params: { id: routine.id } })) },
          { label: "Edit", icon: <Pencil size={14} strokeWidth={1.75} />, onSelect: () => openEditor(routine.id) },
          routine.paused
            ? {
                label: "Resume",
                icon: <Play size={14} strokeWidth={1.75} />,
                onSelect: () => void run(async () => putRoutine(await api.resumeRoutine({ params: { id: routine.id } }))),
              }
            : {
                label: "Pause",
                icon: <Pause size={14} strokeWidth={1.75} />,
                onSelect: () => void run(async () => putRoutine(await api.pauseRoutine({ params: { id: routine.id } }))),
              },
          "sep",
          { label: "Delete", icon: <Trash2 size={14} strokeWidth={1.75} />, danger: true, onSelect: () => setConfirming(true) },
        ]}
      />
      {confirming && (
        <Dialog
          title={`Delete “${routine.name}”?`}
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void doDelete()}>
                Delete routine
              </Button>
            </>
          }
        >
          <p>Deletes the routine and its schedule. Past posts stay.</p>
          {error && <p className="mt-3 text-sm text-danger-text">{error}</p>}
        </Dialog>
      )}
    </span>
  );
}

function Content({ routine, compact }: { routine: Routine; compact?: boolean }) {
  const agent = useApp((s) => s.agents[routine.agentId]);
  const next = routine.paused ? null : routine.nextRunAt ? `Next: ${whenWords(new Date(routine.nextRunAt))}` : null;
  const state = stateLine(routine);
  return (
    <>
      <div className="flex items-center gap-2">
        <Repeat size={14} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-base text-text">{routine.name}</span>
        {!compact && agent && <Avatar name={agent.name} avatar={agent.avatar} size={16} />}
        {!readOnly(routine) && <RoutineMenu routine={routine} />}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 pl-[22px] text-sm text-muted">
        <span className="truncate">{[routine.scheduleText, next, readOnly(routine) ? `Run by ${routine.ownerName ?? "a teammate"}` : null].filter(Boolean).join(" · ")}</span>
        {state && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">{state}</span>
          </>
        )}
      </div>
    </>
  );
}

export function RoutineRow({ routine }: { routine: Routine }) {
  return (
    <div
      {...(readOnly(routine)
        ? {}
        : {
            role: "button",
            tabIndex: 0,
            onClick: () => openEditor(routine.id),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                openEditor(routine.id);
              }
            },
          })}
      className={cx(
        "group flex h-[48px] flex-col justify-center rounded-md px-2 outline-none focus-visible:ring-1 focus-visible:ring-focus touch:h-[56px]",
        !readOnly(routine) && "cursor-pointer hover:bg-surface-1",
      )}
    >
      <Content routine={routine} />
    </div>
  );
}

export function RoutineCard({ routineId }: { routineId: string }) {
  const routine = useApp((s) => s.routines[routineId]);
  useEffect(() => {
    if (!routine) void loadRoutines().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!routine) return null;
  return (
    <div
      {...(readOnly(routine)
        ? {}
        : {
            role: "button",
            tabIndex: 0,
            onClick: () => openEditor(routine.id),
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                openEditor(routine.id);
              }
            },
          })}
      className={cx("card group flex flex-col gap-1 p-3 outline-none focus-visible:ring-1 focus-visible:ring-focus", !readOnly(routine) && "cursor-pointer hover:bg-surface-1")}
    >
      <Content routine={routine} />
    </div>
  );
}
