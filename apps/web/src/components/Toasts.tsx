// Toasts (DESIGN §6.18): bottom-left of the centre column, max 3, never approvals.
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { create } from "zustand";
import { onNotify, useApp } from "../store/app";
import { openChannel } from "../store/ui";
import { Dot } from "./ui";

type Toast = { id: number; kind: "info" | "done" | "error"; text: string; action?: { label: string; run: () => void } };
const useToasts = create<{ list: Toast[] }>(() => ({ list: [] }));
let n = 0;

export function toast(t: Omit<Toast, "id">) {
  const id = ++n;
  useToasts.setState((s) => ({ list: [...s.list, { ...t, id }].slice(-3) }));
  if (t.kind !== "error" && !t.action) setTimeout(() => dismiss(id), 5000);
}
function dismiss(id: number) {
  useToasts.setState((s) => ({ list: s.list.filter((x) => x.id !== id) }));
}

export function Toasts() {
  const list = useToasts((s) => s.list);
  const [hover, setHover] = useState(false);
  useEffect(
    () =>
      onNotify((e) => {
        if (e.kind === "approval" || e.kind === "secret" || e.kind === "signin") return;
        if (e.channelId && e.channelId === useApp.getState().viewingChannelId) return;
        const ch = e.channelId;
        toast({ kind: "done", text: `${e.title}: ${e.body}`, action: ch ? { label: "Open", run: () => openChannel(ch) } : undefined });
      }),
    [],
  );
  if (!list.length) return null;
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="pointer-events-none fixed bottom-4 left-4 z-toast flex flex-col gap-2 md:left-[calc(var(--sidebar-width)+16px)] max-md:bottom-auto max-md:left-3 max-md:right-3 max-md:top-[max(12px,env(safe-area-inset-top))]"
      data-hover={hover}
    >
      {list.map((t) => (
        <div key={t.id} role="status" className="pointer-events-auto flex w-[320px] max-w-[calc(100vw-32px)] items-center max-md:w-full max-md:max-w-none max-md:py-1 gap-2 rounded-lg border border-subtle bg-surface-2 p-3 text-sm fade-in">
          <Dot status={t.kind === "error" ? "failed" : "done"} />
          <span className="min-w-0 flex-1 text-text">{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" aria-label="Dismiss" className="icon-btn" onClick={() => dismiss(t.id)}>
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      ))}
    </div>
  );
}
