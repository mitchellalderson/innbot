import { useCallback, useEffect, useMemo, useState } from "react";
import { Pin, Trash2 } from "lucide-react";
import type { Memory, MemoryConsolidation } from "@innbot/shared";
import { api } from "../lib/api";
import { useApp } from "../store/app";
import { Button, Dialog, Dot, EmptyState, IconButton, PageHeader, Spinner, Tooltip } from "../components/ui";

function useMemories() {
  const [items, setItems] = useState<Memory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api.listMemory().then(setItems, (e) => setError(String(e?.message ?? e)));
  }, []);
  useEffect(reload, [reload]);
  const replace = useCallback((m: Memory) => setItems((l) => l && l.map((x) => (x.id === m.id ? m : x))), []);
  const remove = useCallback((id: string) => setItems((l) => l && l.filter((x) => x.id !== id)), []);
  return { items, error, replace, remove, reload };
}

function NoteRow({ note, onSaved, onDeleted }: { note: Memory; onSaved: (m: Memory) => void; onDeleted: (id: string) => void }) {
  // Team notes are everyone's to read; admins change them.
  const role = useApp((s) => s.boot?.account?.role);
  const readOnly = !!note.team && role !== "owner" && role !== "admin";
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pin = async () => {
    try {
      onSaved(await api.pinMemory({ params: { id: note.id }, body: { pinned: !note.pinned } }));
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
  };

  const save = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      onSaved(await api.updateMemory({ params: { id: note.id }, body: { text: text.trim() } }));
      setEditing(false);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="group border-b border-subtle py-[10px] last:border-b-0">
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea className="input" rows={3} autoFocus aria-label="Edit note" value={text} onChange={(e) => setText(e.target.value)} />
          {error && <p className="text-sm text-danger-text">{error}</p>}
          <div className="flex gap-2">
            <Button variant="primary" size="sm" loading={busy} disabled={!text.trim()} onClick={save}>Save</Button>
            <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setText(note.text); setError(null); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <button type="button" disabled={readOnly} onClick={() => setEditing(true)} className="min-w-0 flex-1 rounded-md px-2 py-1 text-left enabled:hover:bg-surface-1">
            <span className="block text-base text-text">{note.text}</span>
            {note.flag && (
              <span className="mt-1 flex items-start gap-1.5 text-sm text-muted">
                <Dot status="needs_you" className="mt-[6px]" />
                <span>{note.flag === "contradicted" ? "May be out of date" : "Looks outdated"}{note.flagNote ? `: ${note.flagNote}` : ""}</span>
              </span>
            )}
            {note.pinned && <span className="mt-1 block text-sm text-muted">Kept</span>}
            {note.unverified && (
              <Tooltip text="Came from a web page or another agent; not confirmed by you">
                <span className="mt-1 inline-flex items-center gap-1.5 text-sm text-muted">
                  <Dot status="needs_you" />
                  Unverified
                </span>
              </Tooltip>
            )}
          </button>
          {!readOnly && <IconButton label={note.pinned ? "Stop keeping" : "Keep (never tidied away)"} className={note.pinned ? "mt-1" : "mt-1 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100"} onClick={() => void pin()}>
            <Pin size={16} strokeWidth={1.5} className={note.pinned ? "text-accent-text" : undefined} />
          </IconButton>}
          {!readOnly && <IconButton label="Delete note" className="mt-1 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100" onClick={() => setConfirm(true)}>
            <Trash2 size={16} strokeWidth={1.5} />
          </IconButton>}
        </div>
      )}
      {confirm && (
        <Dialog
          title="Delete this note?"
          onClose={() => setConfirm(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={async () => {
                  await api.deleteMemory({ params: { id: note.id } });
                  setConfirm(false);
                  onDeleted(note.id);
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          Deletes this note. The deletion is recorded in the activity ledger.
        </Dialog>
      )}
    </li>
  );
}

function Group({ title, hint, notes, onSaved, onDeleted }: { title: string; hint?: string; notes: Memory[]; onSaved: (m: Memory) => void; onDeleted: (id: string) => void }) {
  if (notes.length === 0) return null;
  return (
    <section className="mb-8 last:mb-0">
      <h2 className="mb-1 text-md font-medium text-text">{title}</h2>
      {hint && <p className="mb-1 text-sm text-muted">{hint}</p>}
      <ul>{notes.map((n) => <NoteRow key={n.id} note={n} onSaved={onSaved} onDeleted={onDeleted} />)}</ul>
    </section>
  );
}

function Groups({ items, agentId, replace, remove }: { items: Memory[]; agentId?: string; replace: (m: Memory) => void; remove: (id: string) => void }) {
  const agents = useApp((s) => s.agents);
  const order = useApp((s) => s.agentOrder);
  const groups = useMemo(() => {
    const team = items.filter((m) => m.team);
    const mine = items.filter((m) => !m.team);
    const about = mine.filter((m) => m.scope === "user_profile");
    const shared = mine.filter((m) => m.scope === "shared");
    const per = (id: string) => mine.filter((m) => (m.scope === "agent_profile" || m.scope === "agent_private") && m.agentId === id);
    const ids = agentId ? [agentId] : [...new Set([...order, ...items.map((m) => m.agentId).filter((x): x is string => !!x)])];
    return { team, about, shared, agents: ids.map((id) => ({ id, name: agents[id]?.name ?? "Unknown agent", notes: per(id) })) };
  }, [items, agentId, agents, order]);

  const total = groups.team.length + groups.about.length + groups.shared.length + groups.agents.reduce((n, g) => n + g.notes.length, 0);
  if (total === 0) return <EmptyState title="No notes yet">Agents save what they learn here. You can edit or delete any note.</EmptyState>;
  return (
    <>
      <Group title="About you" notes={groups.about} onSaved={replace} onDeleted={remove} />
      <Group title="Shared" notes={groups.shared} onSaved={replace} onDeleted={remove} />
      <Group title="Team" hint="Learned in team channels. Everyone's agents use these." notes={groups.team} onSaved={replace} onDeleted={remove} />
      {groups.agents.map((g) => <Group key={g.id} title={g.name} notes={g.notes} onSaved={replace} onDeleted={remove} />)}
    </>
  );
}

function TidyUps({ onUndone }: { onUndone: () => void }) {
  const [items, setItems] = useState<MemoryConsolidation[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const agents = useApp((s) => s.agents);
  useEffect(() => {
    api.listConsolidations().then(setItems, () => setItems([]));
  }, []);
  if (!items?.length) return null;
  const label = (c: MemoryConsolidation) =>
    c.groupKey === "user_profile" ? "About you" : c.groupKey === "shared" ? "Shared" : (agents[c.agentId ?? ""]?.name ?? "An agent");
  const undo = async (c: MemoryConsolidation) => {
    setBusy(c.id);
    try {
      const next = await api.undoConsolidation({ params: { id: c.id } });
      setItems((l) => l && l.map((x) => (x.id === c.id ? next : x)));
      onUndone();
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="mb-8">
      <h2 className="mb-1 text-md font-medium text-text">Recent tidy-ups</h2>
      <ul>
        {items.slice(0, 8).map((c) => (
          <li key={c.id} className="flex items-start gap-3 border-b border-subtle py-[10px] last:border-b-0">
            <div className="min-w-0 flex-1 px-2">
              <p className="text-base text-text">
                {label(c)} · {new Date(c.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                {c.undone && <span className="text-muted"> · undone</span>}
              </p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {c.lines.map((l, i) => (
                  <li key={i} className="text-sm text-muted">{l}</li>
                ))}
              </ul>
            </div>
            {!c.undone && (
              <Button variant="ghost" size="sm" loading={busy === c.id} onClick={() => void undo(c)}>
                Undo
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MemoryPage() {
  const { items, error, replace, remove, reload } = useMemories();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[720px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
        <PageHeader title="Memory" sub="What your agents remember. Edit or delete anything." />
        {error && <p className="text-base text-danger-text">{error}</p>}
        {!items && !error && <Spinner />}
        <TidyUps onUndone={reload} />
        {items && <Groups items={items} replace={replace} remove={remove} />}
      </div>
    </div>
  );
}

export function MemoryList({ agentId }: { agentId?: string }) {
  const { items, error, replace, remove } = useMemories();
  if (error) return <p className="text-sm text-danger-text">{error}</p>;
  if (!items) return <Spinner />;
  return <Groups items={items} agentId={agentId} replace={replace} remove={remove} />;
}
