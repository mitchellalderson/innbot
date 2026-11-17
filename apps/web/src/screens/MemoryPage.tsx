import { useCallback, useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import type { Memory } from "@innbot/shared";
import { api } from "../lib/api";
import { useApp } from "../store/app";
import { Button, Dialog, Dot, EmptyState, IconButton, PageHeader, Spinner, Tooltip } from "../components/ui";

function useMemories() {
  const [items, setItems] = useState<Memory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.listMemory().then(setItems, (e) => setError(String(e?.message ?? e)));
  }, []);
  const replace = useCallback((m: Memory) => setItems((l) => l && l.map((x) => (x.id === m.id ? m : x))), []);
  const remove = useCallback((id: string) => setItems((l) => l && l.filter((x) => x.id !== id)), []);
  return { items, error, replace, remove };
}

function NoteRow({ note, onSaved, onDeleted }: { note: Memory; onSaved: (m: Memory) => void; onDeleted: (id: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
          <button type="button" onClick={() => setEditing(true)} className="min-w-0 flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-1">
            <span className="block text-base text-text">{note.text}</span>
            {note.unverified && (
              <Tooltip text="Came from a web page or another agent; not confirmed by you">
                <span className="mt-1 inline-flex items-center gap-1.5 text-sm text-muted">
                  <Dot status="needs_you" />
                  Unverified
                </span>
              </Tooltip>
            )}
          </button>
          <IconButton label="Delete note" className="mt-1 opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={() => setConfirm(true)}>
            <Trash2 size={16} strokeWidth={1.5} />
          </IconButton>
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

function Group({ title, notes, onSaved, onDeleted }: { title: string; notes: Memory[]; onSaved: (m: Memory) => void; onDeleted: (id: string) => void }) {
  if (notes.length === 0) return null;
  return (
    <section className="mb-8 last:mb-0">
      <h2 className="mb-1 text-md font-medium text-text">{title}</h2>
      <ul>{notes.map((n) => <NoteRow key={n.id} note={n} onSaved={onSaved} onDeleted={onDeleted} />)}</ul>
    </section>
  );
}

function Groups({ items, agentId, replace, remove }: { items: Memory[]; agentId?: string; replace: (m: Memory) => void; remove: (id: string) => void }) {
  const agents = useApp((s) => s.agents);
  const order = useApp((s) => s.agentOrder);
  const groups = useMemo(() => {
    const about = items.filter((m) => m.scope === "user_profile");
    const shared = items.filter((m) => m.scope === "shared");
    const per = (id: string) => items.filter((m) => (m.scope === "agent_profile" || m.scope === "agent_private") && m.agentId === id);
    const ids = agentId ? [agentId] : [...new Set([...order, ...items.map((m) => m.agentId).filter((x): x is string => !!x)])];
    return { about, shared, agents: ids.map((id) => ({ id, name: agents[id]?.name ?? "Unknown agent", notes: per(id) })) };
  }, [items, agentId, agents, order]);

  const total = groups.about.length + groups.shared.length + groups.agents.reduce((n, g) => n + g.notes.length, 0);
  if (total === 0) return <EmptyState title="No notes yet">Agents save what they learn here. You can edit or delete any note.</EmptyState>;
  return (
    <>
      <Group title="About you" notes={groups.about} onSaved={replace} onDeleted={remove} />
      <Group title="Shared" notes={groups.shared} onSaved={replace} onDeleted={remove} />
      {groups.agents.map((g) => <Group key={g.id} title={g.name} notes={g.notes} onSaved={replace} onDeleted={remove} />)}
    </>
  );
}

export function MemoryPage() {
  const { items, error, replace, remove } = useMemories();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[720px] px-6 py-8">
        <PageHeader title="Memory" sub="What your agents remember. Edit or delete anything." />
        {error && <p className="text-base text-danger-text">{error}</p>}
        {!items && !error && <Spinner />}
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
