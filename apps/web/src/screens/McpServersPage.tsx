// Library › MCP servers (§3.5, §13): add, test, switch on and off, sign in and remove, without a
// restart. Every add is tested before it's saved ("Connected — name, 12 tools"). Pasted config is
// reviewed before anything is saved, and key-like values are offered as secrets, never kept in config.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ExternalLink, KeyRound, Server, TriangleAlert } from "lucide-react";
import { looksLikeKey, mcpServerName, parseMcpConfig, type McpAuth, type McpDraft, type McpServer, type McpTestResult } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { plural, relTime } from "../lib/format";
import { useApp } from "../store/app";
import { Button, Dialog, Dot, EffectTag, EmptyState, Field, PageHeader, Select, Spinner, Toggle, cx } from "../components/ui";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[820px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">{children}</div>
    </div>
  );
}

export function McpServersPage() {
  const [list, setList] = useState<McpServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    api.listMcpServers().then(setList, (e) => setError(msg(e)));
  }, []);
  useEffect(load, [load]);
  // Back from a sign-in tab: check again.
  useEffect(() => {
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  return (
    <PageFrame>
      <PageHeader
        title="MCP servers"
        sub="Remote tools your agents can use. An agent gets a server's tools only once you grant it in the agent's settings."
        actions={<Button variant="primary" onClick={() => setAdding(true)}>Add server</Button>}
      />
      {error && <p className="text-base text-danger-text">{error}</p>}
      {!list && !error && <Spinner />}
      {list && list.length === 0 && (
        <EmptyState icon={<Server size={20} strokeWidth={1.5} />} title="No MCP servers yet">
          Add one by URL or paste its config. It's tested before it's saved.
        </EmptyState>
      )}
      <div className="flex flex-col gap-2">
        {list?.map((s) => <ServerRow key={s.id} server={s} onChanged={load} />)}
      </div>
      {adding && <AddServerDialog onClose={() => setAdding(false)} onAdded={() => { setAdding(false); load(); }} />}
    </PageFrame>
  );
}

function authWords(a: McpAuth) {
  if (a.type === "none") return "No sign-in";
  if (a.type === "oauth") return "Each person signs in";
  if (a.type === "bearer") return `Key from secret ${a.secret}`;
  return `${a.header} from secret ${a.secret}`;
}

function TestLine({ test }: { test: McpTestResult | null }) {
  if (!test) return <span className="text-muted">Not tested</span>;
  return (
    <span className={cx("inline-flex items-center gap-1.5", test.ok ? "text-muted" : "text-danger-text")}>
      <Dot status={!test.ok ? "failed" : test.needsSignIn ? "needs_you" : "done"} />
      {test.message}
    </span>
  );
}

function ServerRow({ server, onChanged }: { server: McpServer; onChanged: () => void }) {
  const agents = useApp((s) => s.agents);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ agents: { id: string; name: string }[] } | null>(null);

  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(null);
    }
  };
  const signIn = () =>
    act("signin", async () => {
      const { url } = await api.signInMcpServer({ params: { id: server.id } });
      window.open(url, "_blank", "noopener");
    });
  const askRemove = () => act("remove", async () => setRemoving(await api.mcpServerDeleteImpact({ params: { id: server.id } })));
  const grantedTo = server.agentIds.map((id) => agents[id]?.name).filter(Boolean);

  return (
    <div className="card px-4 py-3">
      <div className="flex items-start gap-4">
        <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
          <div className="text-base font-medium text-text">{server.name}</div>
          <div className="truncate font-mono text-sm text-muted">{server.url}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <TestLine test={server.lastTest} />
            <span className="text-muted">{authWords(server.auth)}</span>
            <span className="text-muted">{grantedTo.length ? `Used by ${grantedTo.join(", ")}` : "No agent uses it yet"}</span>
          </div>
        </button>
        <div className="w-[120px] shrink-0 max-md:w-auto">
          <Toggle label={server.enabled ? "On" : "Off"} checked={server.enabled} disabled={busy !== null} onChange={(v) => act("toggle", () => api.updateMcpServer({ params: { id: server.id }, body: { enabled: v } }))} />
        </div>
      </div>
      {server.auth.type === "oauth" && server.signedIn === false && (
        <p className="mt-2 text-sm text-waiting-text">You haven't signed in yet. Agents ask you to when they need it.</p>
      )}
      {error && <p className="mt-2 text-sm text-danger-text">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy === "test"} onClick={() => act("test", () => api.retestMcpServer({ params: { id: server.id } }))}>Test</Button>
        {server.auth.type === "oauth" &&
          (server.signedIn ? (
            <Button size="sm" variant="ghost" loading={busy === "signout"} onClick={() => act("signout", () => api.signOutMcpServer({ params: { id: server.id } }))}>Sign out</Button>
          ) : (
            <Button size="sm" loading={busy === "signin"} icon={<ExternalLink size={14} strokeWidth={1.75} />} onClick={signIn}>Sign in</Button>
          ))}
        <Button size="sm" variant="ghost" className="!text-danger-text" loading={busy === "remove"} onClick={askRemove}>Remove</Button>
        {server.lastTest && <span className="ml-auto text-sm text-subtle">Tested {relTime(server.lastTest.at)}</span>}
      </div>
      {open && server.lastTest && server.lastTest.tools.length > 0 && <ToolList tools={server.lastTest.tools} prefix={server.name} />}
      {removing && (
        <Dialog
          title={`Remove ${server.name}?`}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
              <Button variant="danger" onClick={() => { setRemoving(null); void act("remove", () => api.deleteMcpServer({ params: { id: server.id } })); }}>Remove</Button>
            </>
          }
        >
          {removing.agents.length ? (
            <p>{removing.agents.map((a) => a.name).join(", ")} will lose its {plural(server.lastTest?.tools.length ?? 0, "tool")} from their next run.</p>
          ) : (
            <p>No agent uses it. Its tools stop being available.</p>
          )}
        </Dialog>
      )}
    </div>
  );
}

function ToolList({ tools, prefix }: { tools: McpTestResult["tools"]; prefix: string }) {
  return (
    <ul className="mt-3 flex flex-col divide-y divide-subtle rounded-md border border-subtle">
      {tools.map((t) => (
        <li key={t.name} className="flex items-start gap-3 px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-sm text-text">{prefix}_{t.name.replace(/[^A-Za-z0-9_]/g, "_")}</div>
            {t.description && <div className="truncate text-sm text-muted">{t.description}</div>}
          </div>
          <EffectTag effect={t.effect} className="shrink-0 text-sm" />
        </li>
      ))}
    </ul>
  );
}

// ---- Add -----------------------------------------------------------------------------------

type AuthKind = McpAuth["type"];

interface Draft {
  name: string;
  url: string;
  auth: AuthKind;
  header: string;
  secretName: string;
  /** A key to save as a secret first (from the form or pasted config). Never sent anywhere else. */
  secretValue: string;
  problems: string[];
}

const blank: Draft = { name: "", url: "", auth: "none", header: "x-api-key", secretName: "", secretValue: "", problems: [] };

const fromParsed = (d: McpDraft): Draft => ({
  name: d.name,
  url: d.url,
  auth: d.auth.type,
  header: d.auth.type === "header" ? d.auth.header : "x-api-key",
  secretName: d.auth.type === "bearer" || d.auth.type === "header" ? d.auth.secret : "",
  secretValue: d.secrets[0]?.value ?? "",
  problems: d.problems,
});

const authOf = (d: Draft): McpAuth =>
  d.auth === "bearer" ? { type: "bearer", secret: d.secretName } : d.auth === "header" ? { type: "header", header: d.header, secret: d.secretName } : d.auth === "oauth" ? { type: "oauth" } : { type: "none" };

const masked = (v: string) => (v.length <= 8 ? "••••" : `${v.slice(0, 4)}••••${v.slice(-4)}`);

function AddServerDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [mode, setMode] = useState<"form" | "paste">("form");
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([{ ...blank }]);
  const [i, setI] = useState(0);
  const d = drafts[i] ?? blank;
  const [test, setTest] = useState<McpTestResult | null>(null);
  const [busy, setBusy] = useState<"test" | "add" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const patch = (p: Partial<Draft>) => {
    setDrafts((all) => all.map((x, j) => (j === i ? { ...x, ...p } : x)));
    setTest(null);
  };

  const review = () => {
    const { drafts: found, error: e } = parseMcpConfig(paste);
    setPasteError(e);
    if (e || !found.length) return;
    setDrafts(found.map(fromParsed));
    setI(0);
    setMode("form");
    setTest(null);
  };

  const needsSecret = d.auth === "bearer" || d.auth === "header";
  const nameOk = /^[a-z][a-z0-9_]{0,23}$/.test(d.name);
  const secretNameOk = !needsSecret || /^[A-Z][A-Z0-9_]{1,63}$/.test(d.secretName);
  const urlKey = (() => {
    try {
      return [...new URL(d.url).searchParams.entries()].some(([k, v]) => looksLikeKey(v, k));
    } catch {
      return false;
    }
  })();
  const ready = nameOk && /^https?:\/\//.test(d.url) && secretNameOk && !urlKey;

  /** The key is saved as a secret (write-only) before testing, so the test uses it the way runs will. */
  const saveSecret = async () => {
    if (needsSecret && d.secretValue) {
      await api.setSecret({ body: { name: d.secretName, value: d.secretValue } });
      patch({ secretValue: "" });
    }
  };

  const runTest = async () => {
    setBusy("test");
    setError(null);
    try {
      await saveSecret();
      setTest(await api.testMcpDraft({ body: { url: d.url, auth: authOf(d), name: d.name } }));
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    setBusy("add");
    setError(null);
    try {
      await api.addMcpServer({ body: { name: d.name, url: d.url, auth: authOf(d) } });
      const rest = drafts.filter((_, j) => j !== i);
      if (rest.length) {
        setDrafts(rest);
        setI(0);
        setTest(null);
      } else onAdded();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      title="Add an MCP server"
      width={560}
      onClose={onClose}
      footer={
        mode === "paste" ? (
          <>
            <Button variant="ghost" onClick={() => setMode("form")}>Back</Button>
            <Button variant="primary" disabled={!paste.trim()} onClick={review}>Review</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button loading={busy === "test"} disabled={!ready || busy !== null} onClick={runTest}>
              {needsSecret && d.secretValue ? "Save key and test" : "Test"}
            </Button>
            <Button variant="primary" loading={busy === "add"} disabled={!ready || !test?.ok || busy !== null} onClick={add}>Add</Button>
          </>
        )
      }
    >
      {mode === "paste" ? (
        <div className="flex flex-col gap-3">
          <p>Paste a server's config, like the JSON from Claude's settings. You review it before anything is saved.</p>
          <textarea aria-label="Config" className="input font-mono text-sm" rows={10} value={paste} placeholder={'{\n  "mcpServers": {\n    "notion": { "url": "https://mcp.notion.com/mcp" }\n  }\n}'} onChange={(e) => setPaste(e.target.value)} />
          {pasteError && <p className="text-sm text-danger-text">{pasteError}</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {drafts.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="text-muted">From your config:</span>
              {drafts.map((x, j) => (
                <button key={j} type="button" onClick={() => { setI(j); setTest(null); }} className={cx("rounded-sm px-2 py-0.5", j === i ? "bg-surface-3 text-text" : "text-muted hover:bg-surface-2")}>{x.name || "server"}</button>
              ))}
            </div>
          )}
          {drafts.length === 1 && !d.url && (
            <button type="button" className="self-start text-sm text-accent-text hover:underline" onClick={() => setMode("paste")}>Paste config instead</button>
          )}
          {d.problems.length > 0 && (
            <div className="rounded-md border border-subtle bg-surface-2 p-3 text-sm">
              {d.problems.map((p) => (
                <p key={p} className="flex items-start gap-2 text-waiting-text"><TriangleAlert size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" />{p}</p>
              ))}
            </div>
          )}
          <Field label="URL" htmlFor="mcp-url" help="The server's Streamable HTTP address, often ending in /mcp." error={urlKey ? "This URL carries a key. Remove it and use a header with a secret instead." : null}>
            <input id="mcp-url" className="input font-mono" value={d.url} placeholder="https://example.com/mcp" onChange={(e) => patch({ url: e.target.value })} onBlur={() => !d.name && d.url && patch({ name: mcpServerName(hostOf(d.url)) })} />
          </Field>
          <Field label="Name" htmlFor="mcp-name" help={`Its tools are called ${d.name || "name"}_tool.`} error={d.name && !nameOk ? "Lowercase letters, digits and underscores." : null}>
            <input id="mcp-name" className="input" value={d.name} onChange={(e) => patch({ name: e.target.value })} />
          </Field>
          <Field label="Sign-in">
            <Select<AuthKind>
              ariaLabel="Sign-in"
              value={d.auth}
              onChange={(v) => patch({ auth: v })}
              options={[
                { value: "none", label: "None" },
                { value: "bearer", label: "API key (bearer token)" },
                { value: "header", label: "API key in a header" },
                { value: "oauth", label: "Each person signs in (OAuth)" },
              ]}
            />
          </Field>
          {d.auth === "header" && (
            <Field label="Header" htmlFor="mcp-header">
              <input id="mcp-header" className="input font-mono" value={d.header} onChange={(e) => patch({ header: e.target.value })} />
            </Field>
          )}
          {needsSecret && (
            <div className="rounded-md border border-subtle bg-surface-2 p-3">
              <p className="flex items-center gap-2 text-sm text-text"><KeyRound size={14} strokeWidth={1.75} />Saved as a secret, never in the server's config</p>
              <div className="mt-3 flex flex-col gap-3">
                <Field label="Secret name" htmlFor="mcp-secret" error={d.secretName && !secretNameOk ? "Capital letters, digits and underscores." : null} help="Everyone who uses it brings their own key under this name.">
                  <input id="mcp-secret" className="input font-mono" value={d.secretName} placeholder="NOTION_TOKEN" onChange={(e) => patch({ secretName: e.target.value.toUpperCase() })} />
                </Field>
                {d.secretValue.length > 0 && (
                  <p className="text-sm text-muted">Found in your config: {masked(d.secretValue)}. It's saved as {d.secretName || "a secret"} when you test.</p>
                )}
                <Field label="Key" htmlFor="mcp-key" help="Leave empty if you already set this secret.">
                  <input id="mcp-key" type="password" autoComplete="off" className="input font-mono" value={d.secretValue} onChange={(e) => patch({ secretValue: e.target.value })} />
                </Field>
              </div>
            </div>
          )}
          {test && (
            <div className={cx("rounded-md border p-3 text-sm", test.ok ? "border-subtle" : "border-danger")}>
              <TestLine test={test} />
              {test.ok && test.tools.length > 0 && <ToolList tools={test.tools} prefix={d.name} />}
            </div>
          )}
          {error && <p className="text-sm text-danger-text">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^(www|mcp|api)\./, "").split(".")[0] ?? "";
  } catch {
    return "";
  }
};
