import { useEffect, useMemo, useState } from "react";
import { Check, Search, TriangleAlert } from "lucide-react";
import type { LedgerEntry } from "@innbot/shared";
import { api } from "../lib/api";
import { relTime } from "../lib/format";
import { go, useUI } from "../store/ui";
import { PageHeader, Spinner, cx } from "../components/ui";

type Ledger = { intact: boolean; count: number; entries: LedgerEntry[] };

const KINDS: { value: LedgerEntry["kind"] | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "approval", label: "Approvals" },
  { value: "effect", label: "Effects" },
  { value: "grant", label: "Grants" },
  { value: "activation", label: "Activations" },
  { value: "connection", label: "Connections" },
  { value: "memory_write", label: "Memory" },
  { value: "secret", label: "Secrets" },
  { value: "routine", label: "Routines" },
  { value: "agent", label: "Agents" },
  { value: "doc", label: "Docs" },
];

function brokenSeq(entries: LedgerEntry[]): number | null {
  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.prevHash !== sorted[i - 1]!.hash) return sorted[i]!.seq;
  }
  return sorted[0]?.seq ?? null;
}

function open(e: LedgerEntry): (() => void) | null {
  if (!e.ref) return null;
  const { type, id } = e.ref;
  if (type === "routine") return () => useUI.setState({ routineEditor: { routineId: id } });
  if (type === "connector") return () => go({ page: "connectors", id });
  if (type === "doc") return () => go({ page: "docs", id });
  return null;
}

export function ActivityPage() {
  const [data, setData] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    api.ledger().then(setData, (e) => setError(String(e?.message ?? e)));
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return [...data.entries]
      .sort((a, b) => b.seq - a.seq)
      .filter((e) => (kind === "all" || e.kind === kind) && (!needle || e.summary.toLowerCase().includes(needle) || e.actor.toLowerCase().includes(needle)));
  }, [data, kind, q]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[820px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
        <PageHeader title="Activity ledger" />
        {error && <p className="text-base text-danger-text">{error}</p>}
        {!data && !error && <Spinner />}
        {data && (
          <>
            {data.intact ? (
              <div className="mb-6 flex items-start gap-3 rounded-lg bg-surface-1 px-4 py-3">
                <Check size={16} strokeWidth={1.5} className="mt-0.5 shrink-0 text-accent-text" aria-hidden />
                <div>
                  <div className="text-base text-text">Intact · {data.count} entries</div>
                  <div className="text-sm text-muted">Each entry is chained to the one before it, so edits would show.</div>
                </div>
              </div>
            ) : (
              <div className="mb-6 flex items-start gap-3 rounded-lg bg-surface-1 px-4 py-3">
                <TriangleAlert size={16} strokeWidth={1.5} className="mt-0.5 shrink-0 text-danger-text" aria-hidden />
                <div className="text-base text-danger-text">Broken chain · check entry #{brokenSeq(data.entries)}</div>
              </div>
            )}

            <div className="mb-4 flex flex-wrap items-center gap-3">
              <div role="group" aria-label="Filter by kind" className="flex flex-wrap gap-1 max-md:-mx-4 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]">
                {KINDS.map((k) => (
                  <button
                    key={k.value}
                    type="button"
                    aria-pressed={kind === k.value}
                    onClick={() => setKind(k.value)}
                    className={cx("h-[28px] shrink-0 whitespace-nowrap rounded-md px-2 text-sm hover:bg-surface-2 touch:h-[44px] touch:px-3", kind === k.value ? "bg-accent-soft text-text" : "text-muted")}
                  >
                    {k.label}
                  </button>
                ))}
              </div>
              <div className="relative ml-auto w-full sm:w-[220px]">
                <Search size={14} strokeWidth={1.75} className="pointer-events-none absolute left-[10px] top-1/2 -translate-y-1/2 text-subtle" aria-hidden />
                <input className="input pl-8" placeholder="Search" aria-label="Search activity" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
            </div>

            {rows.length === 0 ? (
              <p className="py-8 text-center text-base text-muted">Nothing matches.</p>
            ) : (
              <ul className="flex flex-col">
                {rows.map((e) => {
                  const onOpen = open(e);
                  const body = (
                    <>
                      <span className="w-[40px] shrink-0 text-right font-mono text-xs text-subtle">{e.seq}</span>
                      <span className="min-w-0 flex-1 text-base text-text max-md:basis-[calc(100%-52px)]">{e.summary}</span>
                      <span className="hidden shrink-0 font-mono text-xs text-subtle group-hover:inline">{e.hash.slice(0, 10)}</span>
                      <span className="shrink-0 text-sm text-muted max-md:ml-[52px]">{e.actor === "user" ? "You" : `@${e.actor}`}</span>
                      <span className="w-[64px] shrink-0 text-right text-sm text-subtle max-md:w-auto max-md:text-left">{relTime(e.createdAt)}</span>
                    </>
                  );
                  const cls = "group flex w-full items-baseline gap-3 rounded-md px-2 py-2 text-left max-md:flex-wrap max-md:gap-y-0.5";
                  return (
                    <li key={e.id} className="border-b border-subtle last:border-b-0">
                      {onOpen ? (
                        <button type="button" onClick={onOpen} className={cx(cls, "hover:bg-surface-1")}>{body}</button>
                      ) : (
                        <div className={cls}>{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
