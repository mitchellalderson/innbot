// Outbox strip and waits (DESIGN §6.6, spec §10.2, §11): directly above the composer.
import { useState } from "react";
import { ChevronRight, Hourglass } from "lucide-react";
import type { OutboxItem, Wait } from "@innbot/shared";
import { api } from "../lib/api";
import { useApp } from "../store/app";
import { expiresIn, relTime } from "../lib/format";
import { Button, Dialog, cx } from "./ui";
import { toast } from "./Toasts";

function patch(item: OutboxItem) {
  useApp.setState((s) => {
    const t = s.timelines[item.channelId];
    if (!t) return s;
    return { timelines: { ...s.timelines, [item.channelId]: { ...t, outbox: t.outbox.map((x) => (x.id === item.id ? item : x)) } } };
  });
}

export function OutboxStrip({ items, waits, channelId }: { items: OutboxItem[]; waits: Wait[]; channelId: string }) {
  const [open, setOpen] = useState(true);
  const live = items.filter((i) => i.status === "queued" || i.status === "stale");
  const ws = waits.filter((w) => w.status === "waiting");
  if (!live.length && !ws.length) return null;
  return (
    <div className="mb-2 overflow-hidden rounded-lg bg-surface-1" data-channel={channelId}>
      {live.length > 0 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-row w-full items-center gap-2 px-3 text-sm text-text hover:bg-surface-2">
            <ChevronRight size={14} strokeWidth={1.75} className={cx("text-muted transition-transform duration-base", open && "rotate-90")} />
            Outbox · {live.length}
            <span className="text-subtle">Writes waiting for you</span>
          </button>
          {open && live.map((i) => <OutboxRow key={i.id} item={i} />)}
        </>
      )}
      {ws.map((w) => (
        <WaitRow key={w.id} wait={w} first={!live.length} />
      ))}
    </div>
  );
}

function OutboxRow({ item }: { item: OutboxItem }) {
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  const [json, setJson] = useState(() => JSON.stringify(item.input, null, 2));
  const [err, setErr] = useState<string | null>(null);
  const stale = item.status === "stale";

  const act = async (decision: "approve" | "reject" | "discard", extra: { editedInput?: unknown; note?: string } = {}) => {
    setBusy(true);
    try {
      patch(await api.answerOutbox({ params: { id: item.id }, body: { decision, ...extra } }));
      setEditing(false);
      setRejecting(false);
    } catch {
      toast({ kind: "error", text: "Couldn't update the outbox. Try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-subtle px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className={cx("h-2 w-2 shrink-0 rounded-full", stale ? "bg-status-idle" : "bg-status-waiting")} />
        <span className={cx("min-w-0 flex-1 truncate text-sm", stale ? "text-subtle" : "text-text")} title={item.summary}>
          <span className="font-mono">{item.tool}</span> · {item.summary}
        </span>
        <span className="shrink-0 text-xs text-subtle">{stale ? "Out of date" : expiresIn(item.expiresAt)}</span>
        {stale ? (
          <Button size="sm" variant="ghost" loading={busy} onClick={() => void act("discard")}>
            Discard
          </Button>
        ) : (
          <div className="flex shrink-0 gap-1">
            <Button size="sm" variant="primary" loading={busy} onClick={() => void act("approve")}>
              Approve
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRejecting(!rejecting)}>
              Reject
            </Button>
          </div>
        )}
      </div>
      {rejecting && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act("reject", { note: note.trim() || undefined });
          }}
        >
          <input autoFocus className="input h-[28px] text-sm" placeholder="Note for the agent (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" type="submit" variant="secondary" loading={busy}>
            Reject
          </Button>
        </form>
      )}
      {editing && (
        <Dialog
          title={`Edit ${item.tool}`}
          onClose={() => setEditing(false)}
          width={560}
          footer={
            <>
              {err && <p className="mr-auto text-sm text-danger-text">{err}</p>}
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() => {
                  try {
                    const parsed = JSON.parse(json) as unknown;
                    setErr(null);
                    void act("approve", { editedInput: parsed });
                  } catch {
                    setErr("That isn't valid JSON.");
                  }
                }}
              >
                Approve
              </Button>
            </>
          }
        >
          <p className="mb-2">{item.summary}</p>
          <textarea className="input min-h-[220px] font-mono text-sm" value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
        </Dialog>
      )}
    </div>
  );
}

function WaitRow({ wait, first }: { wait: Wait; first: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={cx("flex items-center gap-2 px-3 py-2 text-sm", !first && "border-t border-subtle")}>
      <Hourglass size={14} strokeWidth={1.75} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-text">{wait.origin === "loop" ? `Follow up: ${wait.description}` : wait.description}</span>
      <span className="shrink-0 text-xs text-subtle">{wait.origin === "loop" ? `Due ${relTime(wait.expiresAt)}` : expiresIn(wait.expiresAt).replace("Expires", "Gives up")}</span>
      <Button
        size="sm"
        variant="ghost"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const w = await api.cancelWait({ params: { id: wait.id } });
            useApp.setState((s) => {
              const out = { ...s.timelines };
              for (const [k, t] of Object.entries(out)) if (t.waits.some((x) => x.id === w.id)) out[k] = { ...t, waits: t.waits.map((x) => (x.id === w.id ? w : x)) };
              return { timelines: out };
            });
          } finally {
            setBusy(false);
          }
        }}
      >
        Cancel
      </Button>
    </div>
  );
}
