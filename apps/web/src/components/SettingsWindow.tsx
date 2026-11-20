// Settings window (spec §5.3, §13): searchable, two panes, saves on change.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, Search, TriangleAlert, Trash2, X } from "lucide-react";
import type { Grant, McpServer, ModelProvider, SecretMeta, Settings } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { useApp } from "../store/app";
import { go, setTheme, useUI, type Route, type Theme } from "../store/ui";
import { AutonomyScale, ModelPicker } from "./AgentSheet";
import { ModelSetup, SecretInput } from "./ModelSetup";
import { Button, Dialog, Field, Spinner, Toggle, cx } from "./ui";

type SectionId = "workspace" | "general" | "safety" | "spend" | "models" | "secrets" | "tools" | "about";
const SECTIONS: { id: SectionId; label: string }[] = [
  { id: "workspace", label: "Workspace" },
  { id: "general", label: "General" },
  { id: "safety", label: "Autonomy & safety" },
  { id: "spend", label: "Spend" },
  { id: "models", label: "Models" },
  { id: "secrets", label: "Secrets" },
  { id: "tools", label: "MCP servers & skills" },
  { id: "about", label: "About" },
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Decision model options; "fast" skips the Decisions API. */
const DECISION_MODELS = [
  { id: "openrouter:liquid/d1.2-ultra", label: "Liquid d1.2-ultra (default)" },
  { id: "openrouter:liquid/d1.2", label: "Liquid d1.2" },
  { id: "openrouter:~typesafe/jev-latest", label: "Jev" },
  { id: "fast", label: "Use the fast model" },
];

function Mark() {
  return (
    <>
      <span aria-hidden className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-accent-text" />
      <span className="sr-only">Changed</span>
    </>
  );
}

function Note({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return (
    <p className={cx("mt-1.5 flex items-start gap-1.5 text-sm", warn ? "text-waiting-text" : "text-muted")}>
      {warn && <TriangleAlert size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" />}
      <span>{children}</span>
    </p>
  );
}

function Row({
  label,
  changed,
  onReset,
  note,
  warn,
  children,
}: {
  label: ReactNode;
  changed?: boolean;
  onReset?: () => void;
  note?: ReactNode;
  warn?: boolean;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex h-[28px] items-center gap-2">
        <span className="text-sm font-medium text-text">{label}</span>
        {changed && <Mark />}
        {changed && onReset && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onReset}>Reset</Button>
        )}
      </div>
      {children}
      {note && <Note warn={warn}>{note}</Note>}
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
  changed,
  onReset,
  note,
  warn,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  changed: boolean;
  onReset: () => void;
  note: string;
  warn?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <Toggle
          checked={checked}
          onChange={onChange}
          label={
            <span className="inline-flex items-center gap-2">
              {label}
              {changed && <Mark />}
            </span>
          }
          note={
            warn ? (
              <span className="flex items-start gap-1.5">
                <TriangleAlert size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" />
                <span>{note}</span>
              </span>
            ) : (
              note
            )
          }
          noteWarn={warn}
        />
      </div>
      {changed && <Button size="sm" variant="ghost" onClick={onReset}>Reset</Button>}
    </div>
  );
}

const INITIATIVE_WORD: Record<number, string> = { [-2]: "Much quieter", [-1]: "Quieter", 0: "Balanced", 1: "Louder", 2: "Much louder" };

function timeZones(): string[] {
  try {
    const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    return f ? f("timeZone") : [];
  } catch {
    return [];
  }
}

/**
 * What the organisation does: every agent's prompt starts with it. Owners and admins write it (or tell
 * the Chief of Staff); everyone else reads it. Saved on its own, not with the rest of Settings.
 */
function WorkspaceContextField() {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .getWorkspaceContext()
      .then((c) => {
        setText(c.text);
        setSaved(c.text);
        setCanEdit(c.canEdit);
      })
      .catch(() => setSaved(""));
  }, []);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await api.setWorkspaceContext({ body: { text } });
      setText(c.text);
      setSaved(c.text);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't save it.");
    } finally {
      setBusy(false);
    }
  };
  if (saved === null) return <Spinner />;
  return (
    <div>
      <label htmlFor="ws-context" className="mb-1.5 block text-sm font-medium text-text">
        What this workspace is for
      </label>
      {canEdit ? (
        <>
          <textarea
            id="ws-context"
            className="input min-h-[120px]"
            maxLength={2000}
            placeholder="We work at Inngest. This workspace markets Inngest: positioning, audience research and launches."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {error && <p className="mt-1.5 text-sm text-danger-text">{error}</p>}
          <div className="mt-2 flex items-center gap-2">
            <Button size="sm" variant="primary" disabled={text.trim() === saved.trim()} loading={busy} onClick={() => void save()}>
              Save
            </Button>
            <span className="text-sm text-subtle">{text.trim().length} / 2000</span>
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap text-base text-text">{saved || "Nobody has written this yet."}</p>
      )}
      <p className="mt-1.5 text-sm text-muted">
        Every agent reads this at the start of every run: the team's and everyone's own. {canEdit ? "You can also tell the Chief of Staff." : "Owners and admins change it."}
      </p>
    </div>
  );
}

export function SettingsWindow() {
  const open = useUI((s) => s.settingsOpen);
  if (!open) return null;
  return <SettingsBody />;
}

function SettingsBody() {
  const query = useUI((s) => s.settingsQuery);
  const theme = useUI((s) => s.theme);
  const boot = useApp((s) => s.boot);
  const [section, setSection] = useState<SectionId>("general");
  const role = useApp((st) => st.boot?.account?.role);
  const isAdmin = role === "owner" || role === "admin";
  const [error, setError] = useState<string | null>(null);

  // Values as they were when the window opened, for the changed marks.
  const orig = useRef<{ settings: Settings | null; theme: Theme }>({ settings: boot?.settings ?? null, theme });
  const settings = boot?.settings ?? null;

  const close = () => useUI.setState({ settingsOpen: false, settingsQuery: "" });
  const setQuery = (q: string) => useUI.setState({ settingsQuery: q });

  const [capDraft, setCapDraft] = useState<string>(settings?.dailySpendCapUsd == null ? "" : String(settings.dailySpendCapUsd));
  const [tzDraft, setTzDraft] = useState(settings?.timezone ?? "");
  const zones = useRef(timeZones()).current;

  const [providers, setProviders] = useState<ModelProvider[] | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);
  const [secrets, setSecrets] = useState<SecretMeta[] | null>(null);
  const [secretName, setSecretName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [secretBusy, setSecretBusy] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);
  const [deleteSecret, setDeleteSecret] = useState<string | null>(null);

  const loadProviders = () => api.listProviders().then(setProviders).catch(() => setProviders([]));
  const loadSecrets = () => api.listSecrets().then(setSecrets).catch(() => setSecrets([]));
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const loadGrants = () => api.listGrants().then(setGrants).catch(() => setGrants([]));
  const revoke = async (g: Grant) => {
    try {
      await api.revokeGrant({ params: { id: g.id } });
      setGrants((l) => (l ?? []).filter((x) => x.id !== g.id));
    } catch {
      setError("Couldn't revoke it. Try again.");
    }
  };
  const [mcp, setMcp] = useState<McpServer[] | null>(null);
  const [skillCount, setSkillCount] = useState<{ published: number; drafts: number } | null>(null);
  const loadTools = () => {
    api.listMcpServers().then(setMcp).catch(() => setMcp([]));
    api.listSkills().then((l) => setSkillCount({ published: l.filter((x) => x.status === "published").length, drafts: l.filter((x) => x.status === "draft").length })).catch(() => setSkillCount(null));
  };
  const openLibrary = (r: Route) => {
    close();
    go(r);
  };
  useEffect(() => {
    void loadProviders();
    void loadSecrets();
    void loadGrants();
    loadTools();
    return () => useUI.setState({ settingsQuery: "" });
  }, []);

  if (!settings) {
    return (
      <Dialog title="Settings" onClose={close}>
        <Spinner />
      </Dialog>
    );
  }
  const o = orig.current.settings ?? settings;

  const save = async (body: Partial<Settings>) => {
    setError(null);
    try {
      const next = await api.updateSettings({ body });
      const b = useApp.getState().boot;
      if (b) useApp.setState({ boot: { ...b, settings: next } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save that setting. Try again.");
    }
  };
  const changed = <K extends keyof Settings>(k: K) => !same(settings[k], o[k]);
  const reset = <K extends keyof Settings>(k: K) => () => {
    if (k === "dailySpendCapUsd") setCapDraft(o.dailySpendCapUsd == null ? "" : String(o.dailySpendCapUsd));
    if (k === "timezone") setTzDraft(o.timezone);
    void save({ [k]: o[k] } as Partial<Settings>);
  };

  const commitCap = () => {
    const t = capDraft.trim().replace(/^\$/, "");
    if (t === "") {
      if (settings.dailySpendCapUsd !== null) void save({ dailySpendCapUsd: null });
      return;
    }
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0) {
      setCapDraft(settings.dailySpendCapUsd == null ? "" : String(settings.dailySpendCapUsd));
      return;
    }
    if (n !== settings.dailySpendCapUsd) void save({ dailySpendCapUsd: n });
  };

  const addSecret = async () => {
    setSecretBusy(true);
    setSecretError(null);
    try {
      await api.setSecret({ body: { name: secretName.trim(), value: secretValue } });
      setSecretName("");
      setSecretValue("");
      await loadSecrets();
    } catch (e) {
      setSecretError(e instanceof ApiError ? e.message : "Could not save the secret. Names use capitals, digits and underscores.");
    } finally {
      setSecretBusy(false);
    }
  };
  const removeSecret = async (name: string) => {
    try {
      await api.deleteSecret({ params: { name } });
      await loadSecrets();
    } catch (e) {
      setSecretError(e instanceof ApiError ? e.message : "Could not delete the secret.");
    }
    setDeleteSecret(null);
  };

  const themeOpts: { value: Theme; label: string }[] = [
    { value: "system", label: "System" },
    { value: "light", label: "Light" },
    { value: "dark", label: "Dark" },
  ];

  // ---- Entries: one per setting so search can filter across sections ----
  type Entry = { id: string; section: SectionId; label: string; keywords: string; node: ReactNode };
  const entries: Entry[] = [
    {
      id: "workspaceContext", section: "workspace", label: "What this workspace is for", keywords: "organisation organization company about context purpose org prompt",
      node: <WorkspaceContextField />,
    },
    {
      id: "theme", section: "general", label: "Theme", keywords: "appearance dark light system colour mode",
      node: (
        <Row label="Theme" changed={theme !== orig.current.theme} onReset={() => setTheme(orig.current.theme)}>
          <div role="radiogroup" aria-label="Theme" className="flex gap-2">
            {themeOpts.map((t) => (
              <button
                key={t.value}
                type="button"
                role="radio"
                aria-checked={theme === t.value}
                onClick={() => setTheme(t.value)}
                className={cx(
                  "h-control rounded-md border px-3 text-base",
                  theme === t.value ? "border-accent-text bg-accent-soft text-text" : "border-strong text-muted hover:text-text",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </Row>
      ),
    },
    {
      id: "timezone", section: "general", label: "Timezone", keywords: "time zone clock region",
      node: (
        <Row label="Timezone" changed={changed("timezone")} onReset={reset("timezone")} note="Schedules and quiet hours use this.">
          <input
            aria-label="Timezone"
            list="tz-list"
            className="input"
            value={tzDraft}
            onChange={(e) => setTzDraft(e.target.value)}
            onBlur={() => {
              const t = tzDraft.trim();
              if (t && t !== settings.timezone) void save({ timezone: t });
              else setTzDraft(settings.timezone);
            }}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
          <datalist id="tz-list">{zones.map((z) => <option key={z} value={z} />)}</datalist>
        </Row>
      ),
    },
    {
      id: "suggestRoutines", section: "general", label: "Suggest routines", keywords: "proactive routine repeat schedule offer",
      node: (
        <ToggleRow
          label="Suggest routines"
          note="When you ask for the same kind of work a few times, offer to make it a routine."
          checked={settings.suggestRoutines !== false}
          onChange={(v) => void save({ suggestRoutines: v })}
          changed={changed("suggestRoutines")}
          onReset={reset("suggestRoutines")}
        />
      ),
    },
    {
      id: "awayBrief", section: "general", label: "While you were away", keywords: "proactive brief summary catch up morning digest",
      node: (
        <ToggleRow
          label="While you were away"
          note="After 8 hours or more away, a short brief in Home, once a day."
          checked={settings.awayBrief !== false}
          onChange={(v) => void save({ awayBrief: v })}
          changed={changed("awayBrief")}
          onReset={reset("awayBrief")}
        />
      ),
    },
    {
      id: "topicShiftHints", section: "general", label: "New topic hints", keywords: "proactive topic session context fresh",
      node: (
        <ToggleRow
          label="New topic hints"
          note="In Home and DMs, suggest a new topic when the subject changes. Never switches by itself."
          checked={settings.topicShiftHints !== false}
          onChange={(v) => void save({ topicShiftHints: v })}
          changed={changed("topicShiftHints")}
          onReset={reset("topicShiftHints")}
        />
      ),
    },
    {
      id: "reasoning", section: "general", label: "Show reasoning", keywords: "thinking thought chain transcript",
      node: (
        <ToggleRow
          label="Show reasoning"
          note="Shows what the model thought, as it works."
          checked={settings.showReasoning}
          onChange={(v) => void save({ showReasoning: v })}
          changed={changed("showReasoning")}
          onReset={reset("showReasoning")}
        />
      ),
    },
    {
      id: "memoryTidy", section: "general", label: "Tidy memory nightly", keywords: "memory housekeeping duplicates merge consolidate clean",
      node: (
        <ToggleRow
          label="Tidy memory nightly"
          note="Each night, merges duplicate notes and flags ones that look out of date, including the team's. You can undo it on the Memory page."
          checked={settings.memoryTidy !== false}
          onChange={(v) => void save({ memoryTidy: v })}
          changed={changed("memoryTidy")}
          onReset={reset("memoryTidy")}
        />
      ),
    },
    {
      id: "docRefresh", section: "general", label: "Refresh stale docs", keywords: "docs living stale sections housekeeping outdated update",
      node: (
        <ToggleRow
          label="Refresh stale docs"
          note="Once a week, asks a doc's agent to refresh sections that are old or out of step with newer notes."
          checked={settings.docRefresh !== false}
          onChange={(v) => void save({ docRefresh: v })}
          changed={changed("docRefresh")}
          onReset={reset("docRefresh")}
        />
      ),
    },
    {
      id: "thinking", section: "general", label: "Thinking", keywords: "reasoning effort think model extended",
      node: (
        <Row
          label="Thinking"
          changed={changed("thinking")}
          onReset={reset("thinking")}
          note="How hard models think before answering. More thinking is slower and costs more."
        >
          <select
            aria-label="Thinking"
            className="input w-[160px]"
            value={settings.thinking}
            onChange={(e) => void save({ thinking: e.target.value as typeof settings.thinking })}
          >
            <option value="off">Off</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </Row>
      ),
    },
    {
      id: "autonomy", section: "safety", label: "Global autonomy", keywords: "ceiling approvals ask permission read only full",
      node: (
        <Row
          label="Global autonomy"
          changed={changed("globalAutonomy")}
          onReset={reset("globalAutonomy")}
          warn={settings.globalAutonomy === "full" || settings.globalAutonomy === "mostly"}
          note={
            settings.globalAutonomy === "full"
              ? "Agents will not ask before acting. Lower this if you are unsure."
              : settings.globalAutonomy === "mostly"
                ? "Agents ask only for risky or outward actions."
                : "No agent goes above this, whatever its own ceiling says."
          }
        >
          <AutonomyScale ariaLabel="Global autonomy" value={settings.globalAutonomy} onChange={(v) => v && void save({ globalAutonomy: v })} />
        </Row>
      ),
    },
    {
      id: "vacation", section: "safety", label: "Vacation mode", keywords: "away pause routines holiday",
      node: (
        <ToggleRow
          label="Vacation mode"
          note="Pauses routines and unprompted messages while you are away."
          checked={settings.vacation}
          onChange={(v) => void save({ vacation: v })}
          changed={changed("vacation")}
          onReset={reset("vacation")}
        />
      ),
    },
    {
      id: "self-healing", section: "safety", label: "Fix failing routines", keywords: "self healing routines broken empty diagnose propose",
      node: (
        <ToggleRow
          label="Fix failing routines"
          note="When a routine keeps failing or comes back empty, its agent looks into it and proposes a fix for you to apply."
          checked={settings.selfHealing !== false}
          onChange={(v) => void save({ selfHealing: v })}
          changed={changed("selfHealing")}
          onReset={() => void save({ selfHealing: o.selfHealing !== false })}
        />
      ),
    },
    {
      id: "quiet", section: "safety", label: "Quiet hours", keywords: "night sleep do not disturb notifications start end",
      node: (
        <Row
          label="Quiet hours"
          changed={changed("quietHours")}
          onReset={reset("quietHours")}
          note="Agents hold non-urgent messages until quiet hours end."
        >
          <div className="flex items-center gap-2">
            <input
              type="time"
              aria-label="Quiet hours start"
              className="input w-[120px]"
              value={settings.quietHours.start}
              onChange={(e) => e.target.value && void save({ quietHours: { ...settings.quietHours, start: e.target.value } })}
            />
            <span className="text-muted">to</span>
            <input
              type="time"
              aria-label="Quiet hours end"
              className="input w-[120px]"
              value={settings.quietHours.end}
              onChange={(e) => e.target.value && void save({ quietHours: { ...settings.quietHours, end: e.target.value } })}
            />
          </div>
        </Row>
      ),
    },
    {
      id: "initiative", section: "safety", label: "Initiative", keywords: "dial quieter louder proactive unprompted",
      node: (
        <Row
          label="Initiative"
          changed={changed("initiativeDial")}
          onReset={reset("initiativeDial")}
          warn={settings.initiativeDial === 2}
          note={settings.initiativeDial === 2 ? "Agents will speak up often. Expect more messages." : "How often agents speak up without being asked."}
        >
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted">Quieter</span>
            <input
              type="range"
              min={-2}
              max={2}
              step={1}
              aria-label="Initiative"
              aria-valuetext={INITIATIVE_WORD[settings.initiativeDial]}
              className="min-w-0 flex-1 accent-[var(--accent)]"
              value={settings.initiativeDial}
              onChange={(e) => void save({ initiativeDial: Number(e.target.value) })}
            />
            <span className="text-sm text-muted">Louder</span>
          </div>
          <p className="mt-1 text-center text-sm text-text">{INITIATIVE_WORD[settings.initiativeDial]}</p>
        </Row>
      ),
    },
    {
      id: "grants", section: "safety", label: "Always allowed", keywords: "grants always allow approvals revoke permission learned",
      node: (
        <div className="flex flex-col gap-1.5">
          <span className="block text-sm font-medium text-text">Always allowed</span>
          {grants === null ? (
            <Spinner />
          ) : grants.length === 0 ? (
            <p className="text-sm text-muted">Nothing yet. When you pick "Always allow this" on a request, it shows here.</p>
          ) : (
            <ul className="flex flex-col">
              {grants.map((g) => (
                <li key={g.id} className="flex h-[36px] items-center gap-2 border-b border-subtle last:border-0">
                  <span className="shrink-0 text-sm text-text">{g.agentName}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-sm text-muted" title={g.learned ? "Any input to this target" : "This exact request only"}>
                    {g.learned ? g.covers : `${g.tool} · one exact request`}
                    {g.account && g.account !== "default" ? ` · ${g.account}` : ""}
                  </span>
                  <Button size="sm" variant="ghost" aria-label={`Revoke ${g.tool} for ${g.agentName}`} onClick={() => void revoke(g)}>Revoke</Button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-muted">Destructive actions and runs that read untrusted content still ask every time.</p>
        </div>
      ),
    },
    {
      id: "cap", section: "spend", label: "Daily spend cap", keywords: "budget limit dollars cost money usd",
      node: (
        <Row
          label="Daily spend cap"
          changed={changed("dailySpendCapUsd")}
          onReset={reset("dailySpendCapUsd")}
          warn={settings.dailySpendCapUsd === null}
          note={settings.dailySpendCapUsd === null ? "No cap. Agents can spend without limit." : "Agents pause when today's spend reaches this."}
        >
          <div className="flex items-center gap-2">
            <span className="text-muted">$</span>
            <input
              aria-label="Daily spend cap in dollars"
              inputMode="decimal"
              className="input w-[120px]"
              placeholder="No cap"
              value={capDraft}
              onChange={(e) => setCapDraft(e.target.value)}
              onBlur={commitCap}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </div>
          {boot && <p className="mt-1.5 text-sm text-muted">Spent today: ${boot.spendToday.usd.toFixed(2)}</p>}
        </Row>
      ),
    },
    {
      id: "defaultModel", section: "models", label: "Default model", keywords: "model new agents anthropic openai",
      node: (
        <Row label="Default model" changed={changed("defaultModel")} onReset={reset("defaultModel")} note="New agents start with this.">
          <ModelPicker ariaLabel="Default model" value={settings.defaultModel} providers={providers ?? []} onChange={(id) => void save({ defaultModel: id })} />
        </Row>
      ),
    },
    {
      id: "fastModel", section: "models", label: "Fast model", keywords: "model haiku fast background router summary memory",
      node: (
        <Row label="Fast model" changed={changed("fastModel")} onReset={reset("fastModel")} note="For quick background writing: reading pages, summaries, briefs and saving memories.">
          <ModelPicker ariaLabel="Fast model" value={settings.fastModel} providers={providers ?? []} onChange={(id) => void save({ fastModel: id })} />
        </Row>
      ),
    },
    {
      id: "decisionModel", section: "models", label: "Decision model", keywords: "model decision yes no choice liquid jev openrouter quick",
      node: (
        <Row label="Decision model" changed={changed("decisionModel")} onReset={reset("decisionModel")} note="Quick choices, like who replies in a channel. Needs an OpenRouter key; falls back to the fast model.">
          <select
            aria-label="Decision model"
            className="input w-[220px]"
            value={settings.decisionModel ?? DECISION_MODELS[0]!.id}
            onChange={(e) => void save({ decisionModel: e.target.value })}
          >
            {DECISION_MODELS.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
            {settings.decisionModel && !DECISION_MODELS.some((m) => m.id === settings.decisionModel) && (
              <option value={settings.decisionModel}>{settings.decisionModel}</option>
            )}
          </select>
        </Row>
      ),
    },
    {
      id: "providers", section: "models", label: "Providers", keywords: "api key anthropic openai compatible base url connect",
      node: (
        <div>
          <div className="mb-1.5 flex h-[28px] items-center justify-between">
            <span className="text-sm font-medium text-text">Providers</span>
            {!addingProvider && (
              <Button size="sm" icon={<Plus size={14} strokeWidth={1.75} />} onClick={() => setAddingProvider(true)}>Add provider</Button>
            )}
          </div>
          {providers === null ? (
            <Spinner />
          ) : providers.length === 0 ? (
            <p className="text-sm text-muted">No providers yet.</p>
          ) : (
            <ul className="flex flex-col">
              {providers.map((p) => (
                <li key={p.id} className="flex h-[36px] items-center gap-2 border-b border-subtle last:border-0">
                  <span className="min-w-0 flex-1 truncate text-base text-text">{p.label}</span>
                  <span className={cx("text-sm", p.keySet ? "text-accent-text" : "text-muted")}>{p.keySet ? "Key set" : "No key"}</span>
                </li>
              ))}
            </ul>
          )}
          {addingProvider && (
            <div className="mt-3">
              <ModelSetup onDone={() => { setAddingProvider(false); void loadProviders(); }} />
              <div className="mt-2">
                <Button size="sm" variant="ghost" onClick={() => setAddingProvider(false)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      ),
    },
    {
      id: "secrets", section: "secrets", label: "Secrets", keywords: "token api key password credentials env name value paste",
      node: (
        <div className="flex flex-col gap-4">
          <div>
            <span className="mb-1.5 block text-sm font-medium text-text">Saved secrets</span>
            {secrets === null ? (
              <Spinner />
            ) : secrets.length === 0 ? (
              <p className="text-sm text-muted">Nothing saved yet.</p>
            ) : (
              <ul className="flex flex-col">
                {secrets.map((s) => (
                  <li key={s.name} className="flex h-[36px] items-center gap-2 border-b border-subtle last:border-0">
                    {/* A connector sign-in is kept as <CREDENTIAL>__OAUTH: show it the way the connector does. */}
                    {s.name.endsWith("__OAUTH") ? (
                      <span className="min-w-0 flex-1 truncate text-base text-text">
                        <span className="font-mono">{s.name.slice(0, -"__OAUTH".length)}</span>
                        <span className="text-sm text-muted"> · Sign-in</span>
                      </span>
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-base text-text">
                        <span className="font-mono">{s.name}</span>
                        {s.shared && <span className="text-sm text-muted"> · Shared with the workspace</span>}
                      </span>
                    )}
                    <span className="text-sm text-subtle">Updated {new Date(s.updatedAt).toLocaleDateString()}</span>
                    {(!s.shared || isAdmin) && (
                      <Button size="sm" variant="ghost" icon={<Trash2 size={14} strokeWidth={1.75} />} aria-label={`Delete ${s.name}`} onClick={() => setDeleteSecret(s.name)}>Delete</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1.5 text-sm text-muted">Values are never shown again once saved.</p>
          </div>
          <div className="flex flex-col gap-3 rounded-lg border border-subtle p-3">
            <Field label="Name" htmlFor="sec-name">
              <input
                id="sec-name"
                className="input font-mono"
                placeholder="GITHUB_TOKEN"
                value={secretName}
                onChange={(e) => setSecretName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))}
              />
            </Field>
            <Field label="Value" htmlFor="sec-value">
              <SecretInput id="sec-value" value={secretValue} onChange={setSecretValue} />
            </Field>
            {secretError && <p className="text-sm text-danger-text">{secretError}</p>}
            <div>
              <Button variant="primary" loading={secretBusy} disabled={secretName.length < 2 || !secretValue} onClick={addSecret}>Save secret</Button>
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "mcp", section: "tools", label: "MCP servers", keywords: "mcp server remote tools integration oauth sign in url",
      node: (
        <div className="flex flex-col gap-2">
          {mcp === null ? (
            <Spinner />
          ) : mcp.length === 0 ? (
            <p className="text-sm text-muted">None yet. Each is tested before it's saved, and no agent uses one until you grant it.</p>
          ) : (
            <ul className="flex flex-col">
              {mcp.map((m) => (
                <li key={m.id} className="flex min-h-[36px] items-center gap-3 border-b border-subtle py-1 last:border-0">
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-base text-text">{m.name}</span>
                    <span className={cx("block truncate text-sm", m.lastTest && !m.lastTest.ok ? "text-danger-text" : "text-muted")}>{m.lastTest?.message ?? "Not tested"}</span>
                  </span>
                  <div className="w-[88px] shrink-0">
                    <Toggle label={m.enabled ? "On" : "Off"} checked={m.enabled} onChange={(v) => void api.updateMcpServer({ params: { id: m.id }, body: { enabled: v } }).then(loadTools, () => undefined)} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button size="sm" onClick={() => openLibrary({ page: "mcp" })}>Manage MCP servers</Button>
          </div>
        </div>
      ),
    },
    {
      id: "skills", section: "tools", label: "Skills", keywords: "skill know-how instructions skill.md draft publish",
      node: (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted">
            {skillCount ? `${skillCount.published} published, ${skillCount.drafts} ${skillCount.drafts === 1 ? "draft" : "drafts"}. Drafts are never used until you publish them.` : "Know-how agents read when a task matches."}
          </p>
          <div>
            <Button size="sm" onClick={() => openLibrary({ page: "skills", id: null })}>Manage skills</Button>
          </div>
        </div>
      ),
    },
    {
      id: "version", section: "about", label: "Server version", keywords: "about connector driver sandbox wasm",
      node: (
        <dl className="grid grid-cols-[140px_1fr] gap-y-2 text-base">
          <dt className="text-muted">Server version</dt>
          <dd className="font-mono text-text">{boot?.serverVersion ?? "Unknown"}</dd>
          <dt className="text-muted">Connector driver</dt>
          <dd className="font-mono text-text">{boot?.connectorDriver ?? "Unknown"}</dd>
        </dl>
      ),
    },
  ];

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  const visible = searching
    ? entries.filter((e) => {
        const hay = `${e.label} ${e.keywords} ${SECTIONS.find((s) => s.id === e.section)!.label}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
    : entries.filter((e) => e.section === section);

  const groups = SECTIONS.map((s) => ({ s, items: visible.filter((e) => e.section === s.id) })).filter((g) => g.items.length);

  return (
    <>
      <Dialog title="Settings" width={760} onClose={close}>
        <div className="flex h-[560px] max-h-[70vh] flex-col gap-4 max-md:h-[72dvh] max-md:max-h-none max-md:gap-3">
          <div className="relative">
            <Search size={16} strokeWidth={1.5} className="pointer-events-none absolute left-[10px] top-1/2 -translate-y-1/2 text-subtle" />
            <input
              aria-label="Search settings"
              className="input pl-8 pr-8"
              placeholder="Search settings"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text" onClick={() => setQuery("")}>
                <X size={14} strokeWidth={1.75} />
              </button>
            )}
          </div>
          {/* Phones: sections become a row of tabs that scrolls sideways, above the settings. */}
          <div className="flex min-h-0 flex-1 gap-6 max-md:flex-col max-md:gap-3">
            <nav
              aria-label="Settings sections"
              className="flex w-[160px] shrink-0 flex-col gap-0.5 max-md:-mx-4 max-md:w-auto max-md:flex-row max-md:gap-1 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]"
            >
              {SECTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-current={!searching && section === s.id ? "page" : undefined}
                  onClick={() => { setQuery(""); setSection(s.id); }}
                  className={cx(
                    "h-[32px] rounded-md px-2 text-left text-base max-md:h-[44px] max-md:shrink-0 max-md:whitespace-nowrap max-md:px-3",
                    !searching && section === s.id ? "bg-accent-soft text-text" : "text-muted hover:bg-surface-2 hover:text-text",
                  )}
                >
                  {s.label}
                </button>
              ))}
            </nav>
            <div className="min-w-0 flex-1 overflow-y-auto pr-1">
              {error && <p className="mb-3 text-sm text-danger-text">{error}</p>}
              {searching && groups.length === 0 && <p className="text-base text-muted">No settings match "{query.trim()}".</p>}
              <div className="flex flex-col gap-6">
                {groups.map((g) => (
                  <section key={g.s.id} aria-label={g.s.label} className="flex flex-col gap-5">
                    <h3 className="text-md font-medium text-text">{g.s.label}</h3>
                    {g.items.map((e) => <div key={e.id}>{e.node}</div>)}
                  </section>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Dialog>

      {deleteSecret && (
        <Dialog
          title={`Delete ${deleteSecret}?`}
          onClose={() => setDeleteSecret(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteSecret(null)}>Cancel</Button>
              <Button variant="danger" onClick={() => void removeSecret(deleteSecret)}>Delete secret</Button>
            </>
          }
        >
          Deletes the saved value. Anything that uses {deleteSecret} will fail until you add it again. This cannot be undone.
        </Dialog>
      )}
    </>
  );
}
