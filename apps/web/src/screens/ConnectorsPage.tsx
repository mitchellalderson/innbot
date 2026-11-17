import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, Box, ChevronRight, Cpu, Play, Trash2, TriangleAlert, Wrench } from "lucide-react";
import type { ActivationPlan, ConnectorManifest, ConnectorPackage, ConnectorTestResult, ConnectorTestRun } from "@innbot/shared";
import { api } from "../lib/api";
import { dur, plural, relTime } from "../lib/format";
import { useApp } from "../store/app";
import { go } from "../store/ui";
import { Button, Dialog, Dot, EffectTag, EmptyState, PageHeader, Select, Spinner, cx } from "../components/ui";

type Driver = "inngest-sandbox" | "wasm";
type Tool = ConnectorManifest["tools"][number];

const DRIVER_WORD: Record<Driver, string> = { "inngest-sandbox": "Inngest sandbox", wasm: "Local WASM" };

function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[820px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">{children}</div>
    </div>
  );
}

function DriverText({ driver, prefix }: { driver: Driver | null; prefix?: string }) {
  if (!driver) return null;
  const Icon = driver === "wasm" ? Cpu : Box;
  return (
    <span className="inline-flex items-center gap-1.5 text-muted">
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      {prefix}
      {DRIVER_WORD[driver]}
    </span>
  );
}

function StatusWord({ status, builtin }: { status: ConnectorPackage["status"]; builtin?: boolean }) {
  // Built-in connectors ship pre-approved: active from the start, needing only their key.
  if (status === "active" && builtin) return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="done" />Built in</span>;
  if (status === "active") return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="done" />Active</span>;
  if (status === "needs_reapproval") return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="needs_you" />Needs approval</span>;
  if (status === "removed") return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="offline" />Removed</span>;
  return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="idle" />Draft</span>;
}

export function ConnectorsPage({ id }: { id: string | null }) {
  return id ? <ConnectorDetail id={id} /> : <ConnectorList />;
}

// ---- List ----------------------------------------------------------------------------------

function ConnectorList() {
  const [list, setList] = useState<ConnectorPackage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.listConnectors().then((l) => setList(l.filter((c) => c.status !== "removed")), (e) => setError(String(e?.message ?? e)));
  }, []);
  return (
    <PageFrame>
      <PageHeader title="Connections" sub="Lua tool packages your agents can call. Each runs in a sandbox; credentials stay on the server." />
      {error && <p className="text-base text-danger-text">{error}</p>}
      {!list && !error && <Spinner />}
      {list && list.length === 0 && (
        <EmptyState icon={<Wrench size={20} strokeWidth={1.5} />} title="No connections yet">
          Ask an agent to build one. You review what it can do before anything is activated.
        </EmptyState>
      )}
      <div className="flex flex-col gap-2">
        {list?.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => go({ page: "connectors", id: c.id })}
            className="card flex w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-fast hover:bg-surface-1"
          >
            <div className="min-w-0 flex-1">
              <div className="text-base font-medium text-text">{c.title}</div>
              <div className="truncate text-sm text-muted">{c.description}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <StatusWord status={c.status} builtin={c.builtin} />
                <span className="text-muted">{plural(c.manifest.tools.length, "tool")}</span>
                <span className="text-muted">{plural(c.manifest.hosts.length, "host")}</span>
                <DriverText driver={c.lastDriver} />
              </div>
            </div>
            <ChevronRight size={16} strokeWidth={1.5} className="shrink-0 text-subtle" aria-hidden />
          </button>
        ))}
      </div>
    </PageFrame>
  );
}

// ---- Detail --------------------------------------------------------------------------------

function ConnectorDetail({ id }: { id: string }) {
  const [pkg, setPkg] = useState<ConnectorPackage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const serverDriver = useApp((s) => s.boot?.connectorDriver);
  const sharedComposio = useApp((s) => !!s.boot?.features.includes("shared-composio"));

  const [testsSeen, setTestsSeen] = useState(0);
  const load = useCallback(() => {
    api.getConnector({ params: { id } }).then(setPkg, (e) => setError(String(e?.message ?? e)));
  }, [id]);
  useEffect(() => {
    setPkg(null);
    setError(null);
    load();
  }, [load]);

  const back = (
    <button type="button" onClick={() => go({ page: "connectors", id: null })} className="mb-4 inline-flex items-center gap-1.5 rounded-sm text-sm text-muted hover:text-text">
      <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
      Connections
    </button>
  );

  if (error) return <PageFrame>{back}<p className="text-base text-danger-text">{error}</p></PageFrame>;
  if (!pkg) return <PageFrame>{back}<Spinner /></PageFrame>;

  const pending = pkg.status === "needs_reapproval" || pkg.status === "draft" || (pkg.draftHash !== null && pkg.draftHash !== pkg.activeHash);

  return (
    <PageFrame>
      {back}
      <PageHeader
        title={pkg.title}
        sub={pkg.name === "composio" && sharedComposio ? pkg.description.replace(/ Get an API key.*$/, " Set up on this server: no key needed.") : pkg.description}
        actions={
          <Button variant="ghost" size="sm" className="text-danger-text" icon={<Trash2 size={14} strokeWidth={1.75} />} onClick={() => setRemoving(true)}>
            Remove
          </Button>
        }
      />
      <div className="-mt-3 mb-8 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <StatusWord status={pkg.status} builtin={pkg.builtin} />
        <DriverText driver={pkg.lastDriver} prefix="Runs in: " />
        {serverDriver && <span className="text-subtle">Server default: {DRIVER_WORD[serverDriver]}</span>}
        {pkg.status === "active" && pkg.activeHash && !pending && <span className="text-subtle">Active version <span className="font-mono">{pkg.activeHash.slice(0, 8)}</span></span>}
      </div>

      <div className="flex flex-col gap-10">
        {pending && <ActivationCard pkg={pkg} onChanged={load} testsSeen={testsSeen} />}
        {pkg.activeHash && <SignInSection pkg={pkg} />}
        <ManifestSection manifest={pkg.manifest} serverKeys={pkg.name === "composio" && sharedComposio ? ["COMPOSIO_API_KEY"] : []} />
        <FilesSection pkg={pkg} />
        <TestSection pkg={pkg} onTested={() => setTestsSeen((n) => n + 1)} />
      </div>

      {removing && (
        <Dialog
          title={`Remove ${pkg.title}?`}
          onClose={() => setRemoving(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoving(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={async () => {
                  await api.removeConnector({ params: { id: pkg.id } });
                  setRemoving(false);
                  go({ page: "connectors", id: null });
                }}
              >
                Remove
              </Button>
            </>
          }
        >
          Agents lose these tools. Routines that use them will fail.
        </Dialog>
      )}
    </PageFrame>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-md font-medium text-text">{title}</h2>
      {children}
    </section>
  );
}

function attachWords(a: ConnectorManifest["credentials"][number]["attach"]): string {
  switch (a.type) {
    case "bearer": return "Bearer header";
    case "basic": return "Basic auth";
    case "header": return `Header ${a.header}`;
    case "query": return `Query ?${a.param}=`;
    case "oauth": return "OAuth";
  }
}

function rateWords(r: ConnectorManifest["rateLimit"]): string {
  if (r.perSeconds === 60) return `${r.requests} requests per minute`;
  if (r.perSeconds === 3600) return `${r.requests} requests per hour`;
  if (r.perSeconds === 1) return `${r.requests} requests per second`;
  return `${r.requests} requests per ${r.perSeconds} seconds`;
}

function bytesWords(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)} MB`;
  return `${Math.round(n / 1000)} KB`;
}

const EFFECT_SENTENCE = { read: "Never asks.", write: "Asks unless you chose Always allow.", destructive: "Asks every time." } as const;

function toolFlags(t: Tool): string[] {
  const f: string[] = [];
  if (t.untrusted) f.push("Returns third-party text");
  if (t.idempotent) f.push("Safe to repeat");
  if (t.movesMoney) f.push("Moves money: refused");
  return f;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 border-b border-subtle py-[10px] last:border-b-0 max-md:flex-col max-md:gap-1">
      <div className="w-[120px] shrink-0 text-sm text-muted max-md:w-auto">{label}</div>
      <div className="min-w-0 flex-1 text-base text-text">{children}</div>
    </div>
  );
}

function ManifestSection({ manifest, serverKeys = [] }: { manifest: ConnectorManifest; serverKeys?: string[] }) {
  const l = manifest.limits;
  return (
    <Section title="Manifest">
      <div className="mb-4">
        <Row label="Can reach">
          <ul className="font-mono text-sm">
            {manifest.hosts.map((h) => <li key={h}>{h}</li>)}
          </ul>
        </Row>
        <Row label="Credentials">
          {manifest.credentials.length === 0 ? (
            <span className="text-muted">None</span>
          ) : (
            <ul>
              {manifest.credentials.map((c) => (
                <li key={c.name}>
                  <span className="font-mono text-sm">{c.name}</span> <span className="text-muted">· {serverKeys.includes(c.name) ? "Provided by this server" : attachWords(c.attach)}</span>
                </li>
              ))}
            </ul>
          )}
        </Row>
        <Row label="Rate limit">{rateWords(manifest.rateLimit)}</Row>
        <Row label="Limits">
          <span className="text-muted">{dur(l.timeoutMs)} timeout · {l.memoryMb} MB memory · {bytesWords(l.maxResponseBytes)} response</span>
        </Row>
      </div>
      <div className="overflow-x-auto rounded-lg border border-subtle">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-subtle text-muted">
              <th className="px-3 py-2 font-medium">Tool</th>
              <th className="px-3 py-2 font-medium">Effect</th>
              <th className="px-3 py-2 font-medium">Notes</th>
            </tr>
          </thead>
          <tbody>
            {manifest.tools.map((t) => (
              <tr key={t.name} className="border-b border-subtle align-top last:border-b-0">
                <td className="px-3 py-[10px]">
                  <div className="font-mono text-text">{t.name}</div>
                  <div className="mt-0.5 text-muted">{t.description}</div>
                </td>
                <td className="whitespace-nowrap px-3 py-[10px]"><EffectTag effect={t.effect} /></td>
                <td className="px-3 py-[10px] text-muted">
                  <div>{EFFECT_SENTENCE[t.effect]}</div>
                  {toolFlags(t).map((f) => <div key={f} className={cx(f.startsWith("Moves") && "text-danger-text")}>{f}</div>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

// ---- Files + highlighter -------------------------------------------------------------------

const KEYWORDS = new Set(["local", "function", "end", "if", "then", "else", "elseif", "for", "in", "do", "return", "nil", "true", "false", "and", "or", "not", "while", "break"]);
const TOKEN_RE = /(--[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)(\s*\()?/g;

function highlightLine(line: string, lang: "lua" | "json"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(TOKEN_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push(line.slice(last, i));
    const [full, comment, str, num, ident, paren] = m;
    if (comment !== undefined && lang === "lua") out.push(<span key={k++} className="tok-c">{comment}</span>);
    else if (comment !== undefined) out.push(comment);
    else if (str !== undefined) out.push(<span key={k++} className="tok-s">{str}</span>);
    else if (num !== undefined) out.push(<span key={k++} className="tok-n">{num}</span>);
    else if (ident !== undefined) {
      if (KEYWORDS.has(ident)) out.push(<span key={k++} className="tok-k">{ident}</span>);
      else if (paren !== undefined && lang === "lua") {
        out.push(<span key={k++} className="tok-f">{ident}</span>);
        out.push(paren);
      } else out.push(full);
    } else out.push(full);
    last = i + full.length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

function CodeView({ text, lang }: { text: string; lang: "lua" | "json" }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  return (
    <pre className="code-view max-h-[420px] overflow-auto rounded-lg border border-subtle bg-surface-1 py-3 pr-3 font-mono text-[13px] leading-5 text-text">
      {lines.map((l, i) => (
        <span key={i} className="ln block whitespace-pre pl-3">{highlightLine(l, lang)}{"\n"}</span>
      ))}
    </pre>
  );
}

function FilesSection({ pkg }: { pkg: ConnectorPackage }) {
  const files = useMemo(() => {
    const m: Record<string, string> = { "manifest.json": JSON.stringify(pkg.manifest, null, 2) };
    for (const [k, v] of Object.entries(pkg.files)) m[k] = v;
    return m;
  }, [pkg]);
  const names = Object.keys(files);
  const [sel, setSel] = useState(names[0]!);
  const current = files[sel] !== undefined ? sel : names[0]!;
  return (
    <Section title="Files">
      <div className="flex flex-col gap-3 sm:flex-row">
        <ul className="flex shrink-0 flex-row flex-wrap gap-1 sm:w-[200px] sm:flex-col">
          {names.map((n) => (
            <li key={n}>
              <button
                type="button"
                onClick={() => setSel(n)}
                className={cx("w-full truncate rounded-md px-2 py-1 text-left font-mono text-sm hover:bg-surface-2 touch:min-h-[44px]", n === current ? "bg-accent-soft text-text" : "text-muted")}
              >
                {n}
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1">
          <CodeView text={files[current]!} lang={current.endsWith(".json") ? "json" : "lua"} />
        </div>
      </div>
    </Section>
  );
}

// ---- Test ----------------------------------------------------------------------------------

function sampleInput(schema: Record<string, unknown>): string {
  const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[]; default?: unknown }>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(props)) {
    if (!required.includes(k)) continue;
    if (p.default !== undefined) out[k] = p.default;
    else if (p.enum?.length) out[k] = p.enum[0];
    else if (p.type === "number" || p.type === "integer") out[k] = 1;
    else if (p.type === "boolean") out[k] = true;
    else if (p.type === "array") out[k] = [];
    else if (p.type === "object") out[k] = {};
    else out[k] = k === "query" ? "inngest" : "sample";
  }
  return JSON.stringify(out, null, 2);
}

function TestSection({ pkg, onTested }: { pkg: ConnectorPackage; onTested?: () => void }) {
  const tools = pkg.manifest.tools;
  const [tool, setTool] = useState(tools[0]!.name);
  const [input, setInput] = useState(() => sampleInput(tools[0]!.input));
  const defaultAccount = pkg.accounts.find((a) => a.isDefault)?.id ?? pkg.accounts[0]?.id ?? "";
  const [account, setAccount] = useState(defaultAccount);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ConnectorTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pick = (name: string) => {
    setTool(name);
    const t = tools.find((x) => x.name === name);
    if (t) setInput(sampleInput(t.input));
    setResult(null);
  };

  const run = async () => {
    setError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(input || "{}");
    } catch {
      setError("The input is not valid JSON.");
      return;
    }
    setRunning(true);
    try {
      setResult(await api.testConnector({ params: { id: pkg.id }, body: { tool, input: parsed, ...(account ? { account } : {}) } }));
      onTested?.();
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Section title="Test">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-3">
          <div className="min-w-[200px] flex-1">
            <label className="label">Tool</label>
            <Select ariaLabel="Tool" value={tool} onChange={pick} options={tools.map((t) => ({ value: t.name, label: t.name }))} />
          </div>
          {pkg.accounts.length > 0 && (
            <div className="min-w-[200px] flex-1">
              <label className="label">Account</label>
              <Select ariaLabel="Account" value={account} onChange={setAccount} options={pkg.accounts.map((a) => ({ value: a.id, label: a.label }))} />
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="test-input">Input</label>
          <textarea id="test-input" className="input font-mono text-[13px]" rows={5} spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} />
        </div>
        <div>
          <Button variant="secondary" loading={running} icon={<Play size={14} strokeWidth={1.75} />} onClick={run}>Run</Button>
        </div>
        {error && <p className="text-sm text-danger-text">{error}</p>}
        {result && (
          <div className="rounded-lg border border-subtle p-3">
            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1.5 text-muted"><Dot status={result.ok ? "done" : "failed"} />{result.ok ? "OK" : "Failed"}</span>
              <span className="text-muted">{dur(result.durationMs)}</span>
              <DriverText driver={result.driver} />
              {result.replayed && <span className="text-subtle">Replayed from a recording</span>}
            </div>
            <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-1 p-3 font-mono text-[13px] leading-5 text-text">{result.output}</pre>
          </div>
        )}
      </div>
    </Section>
  );
}

// ---- Activation ----------------------------------------------------------------------------

function ActivationCard({ pkg, onChanged, testsSeen }: { pkg: ConnectorPackage; onChanged: () => void; testsSeen: number }) {
  const [plan, setPlan] = useState<ActivationPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    api.activationPlan({ params: { id: pkg.id } }).then(setPlan, (e) => setError(String(e?.message ?? e)));
  }, [pkg.id, pkg.draftHash, testsSeen]);

  if (dismissed) return null;
  if (error) return <p className="text-sm text-danger-text">{error}</p>;
  if (!plan) return <Spinner />;

  const activate = async () => {
    setBusy(true);
    try {
      await api.activateConnector({ params: { id: pkg.id }, body: { hash: plan.hash } });
      onChanged();
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border-[1.5px] border-waiting p-4">
      <h2 className="text-md font-medium text-text">Activate {pkg.title}?</h2>
      <p className="mt-1 text-sm text-muted">Nothing runs until you approve what it can do.</p>

      {plan.reachChanges.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-1.5 text-sm font-medium text-text">Changes since the active version</h3>
          <ul className="flex flex-col gap-1">
            {plan.reachChanges.map((c) => (
              <li key={c} className="flex items-start gap-2 text-base text-waiting-text">
                <TriangleAlert size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" aria-hidden />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4">
        <Row label="Can reach"><ul className="font-mono text-sm">{plan.hosts.map((h) => <li key={h}>{h}</li>)}</ul></Row>
        <Row label="Credentials">{plan.credentials.length ? <span className="font-mono text-sm">{plan.credentials.join(", ")}</span> : <span className="text-muted">None</span>}</Row>
        {(plan.signIns ?? []).length > 0 && (
          <Row label="Signs in at">
            <ul className="font-mono text-sm">{plan.signIns!.map((s) => <li key={s.credential}>{s.at}</li>)}</ul>
          </Row>
        )}
        <Row label="Rate limit">{plan.rateLimit}</Row>
        <Row label="Tools">
          <ul className="flex flex-col gap-1">
            {plan.tools.map((t) => (
              <li key={t.name} className="flex flex-wrap items-center gap-x-3">
                <span className="font-mono text-sm">{t.name}</span>
                <EffectTag effect={t.effect} className="text-sm" />
                {t.untrusted && <span className="text-sm text-muted">Returns third-party text</span>}
                {t.movesMoney && <span className="text-sm text-danger-text">Moves money: refused</span>}
              </li>
            ))}
          </ul>
        </Row>
      </div>

      <TestEvidence plan={plan} />

      <div className="mt-4 flex items-center gap-2">
        <Button variant="primary" loading={busy} onClick={activate}>Activate</Button>
        <Button variant="ghost" onClick={() => setDismissed(true)}>Not now</Button>
        <span className="ml-auto font-mono text-xs text-subtle">{plan.hash.slice(0, 12)}</span>
      </div>
    </section>
  );
}

// ---- Test evidence on the activation card -------------------------------------------------------

/** Every test of exactly this version: what went in, each HTTP call, what came out. */
function TestEvidence({ plan }: { plan: ActivationPlan }) {
  const tests = plan.tests ?? [];
  const untested = plan.untestedTools ?? [];
  return (
    <div className="mt-6">
      <h3 className="mb-1.5 text-sm font-medium text-text">What the tests showed</h3>
      {untested.length > 0 && (
        <p className="mb-2 flex items-start gap-2 text-base text-waiting-text">
          <TriangleAlert size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" aria-hidden />
          <span>
            {tests.length === 0 ? "This version hasn't been tested. " : "Not tested yet: "}
            {tests.length === 0 ? "Run a test below to see what it does before you decide." : <span className="font-mono text-sm">{untested.join(", ")}</span>}
          </span>
        </p>
      )}
      {tests.length > 0 && (
        <ul className="flex flex-col gap-2">
          {tests.map((t) => (
            <TestRunItem key={t.id} run={t} />
          ))}
        </ul>
      )}
    </div>
  );
}

function TestRunItem({ run }: { run: ConnectorTestRun }) {
  const [open, setOpen] = useState(false);
  const blocked = run.calls.filter((c) => c.status === 0).length;
  return (
    <li className="rounded-md border border-subtle">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-surface-1">
        <ChevronRight size={14} strokeWidth={1.75} className={cx("shrink-0 text-muted transition-transform", open && "rotate-90")} aria-hidden />
        <Dot status={run.ok ? "done" : "failed"} />
        <span className={run.ok ? "text-text" : "text-danger-text"}>{run.ok ? "Worked" : "Failed"}</span>
        <span className="font-mono text-text">{run.tool}</span>
        <span className="text-muted">{plural(run.calls.length, "call")}</span>
        {blocked > 0 && <span className="text-danger-text">{blocked} refused</span>}
        {run.replayed && <span className="text-muted">Replayed, no network</span>}
        <span className="ml-auto text-subtle">
          {run.by} · {relTime(run.createdAt)} · {run.durationMs < 1000 ? "<1s" : dur(run.durationMs)}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-subtle px-3 py-3">
          <Evidence label="Input">
            <Pre>{JSON.stringify(run.input ?? {}, null, 2)}</Pre>
          </Evidence>
          <Evidence label="Network">
            {run.calls.length === 0 ? (
              <span className="text-sm text-muted">No HTTP calls</span>
            ) : (
              <ul className="flex flex-col gap-1 font-mono text-sm">
                {run.calls.map((c, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="w-[56px] shrink-0 text-muted">{c.method}</span>
                    <span className="min-w-0 flex-1 break-all text-text">{c.url}</span>
                    <span className={cx("shrink-0", c.status === 0 || c.status >= 400 ? "text-danger-text" : "text-muted")}>
                      {c.status === 0 ? "Refused" : c.status}
                      {c.replayed ? " · replayed" : ""}
                    </span>
                    {c.error && <span className="basis-full pl-[64px] text-danger-text">{c.error}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Evidence>
          <Evidence label={run.ok ? "Output" : "Error"}>
            <Pre danger={!run.ok}>{run.output}</Pre>
          </Evidence>
          {run.logs.length > 0 && (
            <Evidence label="Logs">
              <Pre>{run.logs.join("\n")}</Pre>
            </Evidence>
          )}
          <span className="text-xs text-subtle">
            Ran in {DRIVER_WORD[run.driver]}. Credentials were attached by the server and are hidden.
          </span>
        </div>
      )}
    </li>
  );
}

function Evidence({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted">{label}</div>
      {children}
    </div>
  );
}

function Pre({ children, danger }: { children: ReactNode; danger?: boolean }) {
  return (
    <pre className={cx("max-h-[240px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-1 p-3 font-mono text-[13px] leading-5", danger ? "text-danger-text" : "text-text")}>
      {children}
    </pre>
  );
}

// ---- OAuth sign-in -------------------------------------------------------------------------------

type SignInState = { credential: string; at: string; ready: boolean; signedIn: boolean; expiresAt: string | null; needs: string[] };

/** Credentials you sign in for (OAuth with your own app). Tokens stay on the server. */
function SignInSection({ pkg }: { pkg: ConnectorPackage }) {
  const [rows, setRows] = useState<SignInState[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.connectorOAuthStatus({ params: { id: pkg.id } }).then(setRows, () => setRows([]));
  }, [pkg.id]);
  useEffect(() => {
    load();
    // Signing in happens in another tab: look again when this one gets focus back.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  if (!rows?.length) return null;

  const signIn = async (credential: string) => {
    setError(null);
    setBusy(credential);
    // Open the tab now, in the click, so it isn't blocked as a popup; point it at the provider after.
    const tab = window.open("about:blank", "_blank");
    try {
      const r = await api.connectorOAuthStart({ params: { id: pkg.id }, body: { credential } });
      if (tab) tab.location.href = r.url;
      else window.location.assign(r.url);
    } catch (e) {
      tab?.close();
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusy(null);
    }
  };
  const signOut = async (credential: string) => {
    setBusy(credential);
    try {
      await api.connectorOAuthSignOut({ params: { id: pkg.id, credential } });
      load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section title="Sign-in">
      <ul className="flex flex-col gap-3">
        {rows.map((r) => (
          <li key={r.credential} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Dot status={r.signedIn ? "done" : "needs_you"} />
            <span className="font-mono text-sm text-text">{r.credential}</span>
            <span className="text-sm text-muted">
              {r.signedIn ? "Signed in" : r.ready ? "Not signed in" : `Needs ${r.needs.join(" and ")} first`} · at <span className="font-mono">{r.at}</span>
            </span>
            <span className="ml-auto flex gap-2">
              {r.signedIn && (
                <Button variant="ghost" size="sm" loading={busy === r.credential} onClick={() => signOut(r.credential)}>
                  Sign out
                </Button>
              )}
              {r.ready && (
                <Button variant={r.signedIn ? "ghost" : "primary"} size="sm" loading={busy === r.credential} onClick={() => signIn(r.credential)}>
                  {r.signedIn ? "Sign in again" : "Sign in"}
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-sm text-danger-text">{error}</p>}
    </Section>
  );
}
