// Library › Docs: the living docs the agents maintain. List, read (section by section), edit as
// markdown, and a history panel with each version's author, note, unverified mark and Revert.
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, FileText, History, Pencil, Trash2 } from "lucide-react";
import type { Doc, DocVersion } from "@innbot/shared";
import { api } from "../lib/api";
import { relTime } from "../lib/format";
import { useApp } from "../store/app";
import { findDoc, loadDocs, useDocs } from "../store/docs";
import { go } from "../store/ui";
import { Markdown } from "../components/Markdown";
import { Button, Dialog, Dot, EmptyState, PageHeader, Spinner, Tooltip, cx } from "../components/ui";
import { toast } from "../components/Toasts";

function useAuthorName() {
  const agents = useApp((s) => s.agents);
  return (author: string, agentId?: string | null) => {
    if (author === "user") return "You";
    if (author === "seed") return "innbot";
    const a = agentId ? agents[agentId] : Object.values(agents).find((x) => x.slug === author);
    return a?.name ?? author;
  };
}

function Unverified({ small }: { small?: boolean }) {
  return (
    <Tooltip text="Written by an agent after reading untrusted content; not confirmed by you">
      <span className={cx("inline-flex items-center gap-1.5 text-muted", small ? "text-xs" : "text-sm")}>
        <Dot status="needs_you" />
        Unverified
      </span>
    </Tooltip>
  );
}

/** Splits markdown on `## ` headings (outside code fences). */
function sectionsOf(body: string) {
  const out: { heading: string | null; text: string }[] = [{ heading: null, text: "" }];
  let fenced = false;
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && !line.startsWith("###") ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (m) out.push({ heading: m[1]!, text: "" });
    else out[out.length - 1]!.text += line + "\n";
  }
  return out.filter((s) => s.heading !== null || s.text.trim());
}

function DocBody({ body }: { body: string }) {
  const sections = useMemo(() => sectionsOf(body), [body]);
  return (
    <div className="flex flex-col gap-6">
      {sections.map((s, i) => (
        <section key={i} id={s.heading ? `s-${s.heading.toLowerCase().replace(/\s+/g, "-")}` : undefined}>
          {s.heading && <h2 className="mb-2 text-md font-medium text-text">{s.heading}</h2>}
          {s.text.trim() && <Markdown text={s.text.trim()} className={cx("text-md", !s.heading && "text-muted")} />}
        </section>
      ))}
    </div>
  );
}

function DocList() {
  const docs = useDocs((s) => s.docs);
  const loaded = useDocs((s) => s.loaded);
  const agents = useApp((s) => s.agents);
  const name = useAuthorName();
  const list = Object.values(docs).sort((a, b) => a.title.localeCompare(b.title));
  return (
    <div className="mx-auto w-full max-w-[720px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
      <PageHeader title="Docs" sub="Living docs your agents keep current. Edit or revert anything." />
      {!loaded && <Spinner />}
      {loaded && list.length === 0 && <EmptyState title="No docs yet">Agents keep shared docs here, like a positioning brief.</EmptyState>}
      <ul>
        {list.map((d) => (
          <li key={d.id} className="border-b border-subtle last:border-b-0">
            <button type="button" onClick={() => go({ page: "docs", id: d.slug })} className="flex w-full items-center gap-3 rounded-md px-2 py-3 text-left hover:bg-surface-1">
              <FileText size={16} strokeWidth={1.5} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block text-base text-text">{d.title}</span>
                <span className="block text-sm text-muted">
                  {d.ownerAgentId && agents[d.ownerAgentId] ? `Kept by ${agents[d.ownerAgentId]!.name} · ` : ""}
                  Updated {relTime(d.updatedAt)} by {name(d.updatedBy)}
                </span>
              </span>
              {d.tainted && <Unverified small />}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HistoryPanel({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const rev = useDocs((s) => s.rev[doc.id] ?? 0);
  const name = useAuthorName();
  const [items, setItems] = useState<DocVersion[] | null>(null);
  const [confirm, setConfirm] = useState<DocVersion | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.docHistory({ params: { id: doc.id } }).then(setItems, () => setItems([]));
  }, [doc.id, rev]);

  const revert = async (v: DocVersion) => {
    setBusy(true);
    try {
      await api.revertDoc({ params: { id: doc.id }, body: { versionId: v.id } });
      setConfirm(null);
    } catch {
      toast({ kind: "error", text: "Couldn't revert the doc." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside aria-label="History" className="flex w-full shrink-0 flex-col border-subtle lg:w-[320px] lg:border-l">
      <div className="flex h-12 items-center justify-between px-4">
        <p className="text-base font-medium text-text">History</p>
        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>
      {!items && <div className="px-4"><Spinner /></div>}
      <ol className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {items?.map((v) => (
          <li key={v.id} className="group rounded-md px-2 py-[10px] hover:bg-surface-1">
            <div className="flex items-baseline gap-2 text-sm">
              <span className="font-medium text-text">{name(v.author, v.authorAgentId)}</span>
              <span className="text-xs text-subtle">v{v.version} · {relTime(v.createdAt)}</span>
            </div>
            <p className="mt-0.5 text-sm text-muted">
              {v.section && <span className="text-text">{v.section}: </span>}
              {v.note}
            </p>
            <div className="mt-1 flex h-[28px] items-center gap-2">
              {v.unverified && <Unverified small />}
              {v.version === doc.version ? (
                <span className="ml-auto text-xs text-subtle">Current</span>
              ) : (
                <Button variant="ghost" size="sm" className="ml-auto opacity-0 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100" onClick={() => setConfirm(v)}>
                  Revert
                </Button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {confirm && (
        <Dialog
          title={`Revert to version ${confirm.version}?`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
              <Button variant="primary" loading={busy} onClick={() => void revert(confirm)}>Revert</Button>
            </>
          }
        >
          Saves version {confirm.version} as a new version. Nothing is lost; the change is recorded in the activity ledger.
        </Dialog>
      )}
    </aside>
  );
}

function Editor({ doc, onDone }: { doc: Doc; onDone: () => void }) {
  const [text, setText] = useState(doc.body);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      await api.updateDoc({ params: { id: doc.id }, body: { body: text, note: note.trim() || undefined } });
      onDone();
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };
  const changed = text.trimEnd() !== doc.body.trimEnd();
  return (
    <div className="flex flex-col gap-3">
      <textarea
        className="input min-h-[480px] font-mono text-sm leading-5 touch:min-h-[50dvh]"
        aria-label="Doc markdown"
        autoFocus
        spellCheck
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <input className="input" aria-label="Change note" placeholder="What changed (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      {error && <p className="text-sm text-danger-text">{error}</p>}
      <div className="flex gap-2">
        <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void save()}>Save</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function DocView({ docRef }: { docRef: string }) {
  const doc = useDocs((s) => findDoc(s.docs, docRef));
  const loaded = useDocs((s) => s.loaded);
  const agents = useApp((s) => s.agents);
  const name = useAuthorName();
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (!doc) {
    return loaded ? (
      <EmptyState title="Doc not found">
        <Button variant="secondary" onClick={() => go({ page: "docs", id: null })}>All docs</Button>
      </EmptyState>
    ) : (
      <div className="p-8"><Spinner /></div>
    );
  }
  const owner = doc.ownerAgentId ? agents[doc.ownerAgentId] : undefined;
  return (
    <div className="flex h-full flex-col lg:flex-row">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[720px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
          <button type="button" onClick={() => go({ page: "docs", id: null })} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-text touch:min-h-[44px]">
            <ChevronLeft size={14} strokeWidth={1.75} />
            Docs
          </button>
          <PageHeader
            title={doc.title}
            sub={
              <span className="inline-flex flex-wrap items-center gap-x-2">
                {owner && <span>Kept by {owner.name} ·</span>}
                <span>Updated {relTime(doc.updatedAt)} by {name(doc.updatedBy)}</span>
                {doc.tainted && <Unverified />}
              </span>
            }
            actions={
              !editing && (
                <>
                  <Button variant="ghost" icon={<History size={16} strokeWidth={1.5} />} onClick={() => setHistory((h) => !h)} aria-pressed={history}>
                    History
                  </Button>
                  <Button variant="secondary" icon={<Pencil size={16} strokeWidth={1.5} />} onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                  <Tooltip text="Delete doc">
                    <Button variant="ghost" aria-label="Delete doc" icon={<Trash2 size={16} strokeWidth={1.5} />} onClick={() => setDeleting(true)} />
                  </Tooltip>
                </>
              )
            }
          />
          {editing ? <Editor doc={doc} onDone={() => setEditing(false)} /> : <DocBody body={doc.body} />}
        </div>
      </div>
      {history && <HistoryPanel doc={doc} onClose={() => setHistory(false)} />}
      {deleting && <DeleteDocDialog doc={doc} onClose={() => setDeleting(false)} />}
    </div>
  );
}

/** States the impact first (§6.8): its history goes, and routines that mention it won't find it. */
function DeleteDocDialog({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const [impact, setImpact] = useState<{ versions: number; routines: { id: string; name: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.docDeleteImpact({ params: { id: doc.id } }).then(setImpact, () => setImpact({ versions: 0, routines: [] }));
  }, [doc.id]);
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteDoc({ params: { id: doc.id } });
      await loadDocs();
      toast({ kind: "done", text: `Deleted ${doc.title}` });
      go({ page: "docs", id: null });
    } catch (e) {
      toast({ kind: "error", text: e instanceof Error ? e.message : "Couldn't delete the doc. Try again." });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Delete ${doc.title}?`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={busy} disabled={!impact} onClick={() => void remove()}>Delete</Button>
        </>
      }
    >
      {!impact ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-2">
          <p>This can't be undone. {impact.versions === 1 ? "Its one version goes" : `All ${impact.versions} versions go`} with it, and agents will no longer see it.</p>
          {impact.routines.length > 0 && (
            <p>
              {impact.routines.length === 1 ? "This routine mentions it" : "These routines mention it"} and won't find it any more:{" "}
              {impact.routines.map((r) => r.name).join(", ")}.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function DocsPage({ id }: { id: string | null }) {
  useEffect(() => {
    void loadDocs().catch(() => useDocs.setState({ loaded: true }));
  }, []);
  return <div className="h-full overflow-y-auto">{id ? <DocView key={id} docRef={id} /> : <DocList />}</div>;
}
