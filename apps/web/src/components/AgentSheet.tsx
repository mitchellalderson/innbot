// Agent create and edit sheet (spec §12), plus the delete flow (§2.1).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronRight, ChevronsUpDown, Search, TriangleAlert, X } from "lucide-react";
import { AUTONOMY_ORDER, type Agent, type Autonomy, type ConnectorPackage, type McpServer, type ModelProvider, type Skill, type Starter } from "@innbot/shared";
import { api, ApiError, type RouteRes } from "../lib/api";
import { loadBootstrap, useApp } from "../store/app";
import { go, openChannel, useUI } from "../store/ui";
import { SharePanel, SharedAgentView } from "./ShareAgent";
import { AVATAR_COLORS, Avatar, Button, Dialog, Field, IconButton, Select, Sheet, Spinner, Toggle, Tooltip, Dot, cx } from "./ui";

// ---- Shared pieces (also used by SettingsWindow) ---------------------------------------------

export const AUTONOMY_LABEL: Record<Autonomy, string> = {
  read_only: "Read only",
  ask_first: "Ask first",
  code: "Code",
  mostly: "Mostly on its own",
  full: "Full",
};
const AUTONOMY_HINT: Record<Autonomy, string> = {
  read_only: "Looks, never changes anything.",
  ask_first: "Asks before every change.",
  code: "Changes code freely, asks for the rest.",
  mostly: "Asks only for risky or outward actions.",
  full: "Never asks. Use with care.",
};

/** Worded low-to-high scale. `allowNull` adds "Use my global setting" set apart above. */
export function AutonomyScale({
  value,
  onChange,
  allowNull,
  ariaLabel,
}: {
  value: Autonomy | null;
  onChange: (v: Autonomy | null) => void;
  allowNull?: boolean;
  ariaLabel: string;
}) {
  const row = (v: Autonomy | null, label: string, hint: string) => {
    const on = value === v;
    return (
      <button
        key={v ?? "global"}
        type="button"
        role="radio"
        aria-checked={on}
        onClick={() => onChange(v)}
        className={cx(
          "flex w-full items-center gap-3 rounded-md border px-3 py-1.5 text-left",
          on ? "border-accent-text bg-accent-soft" : "border-strong hover:bg-surface-1",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-base text-text">{label}</span>
          <span className="block text-sm text-muted">{hint}</span>
        </span>
        {on && <Check size={16} strokeWidth={1.5} className="shrink-0 text-accent-text" />}
      </button>
    );
  };
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex flex-col gap-1.5">
      {allowNull && (
        <>
          {row(null, "Use my global setting", "Follows Settings › Autonomy and safety.")}
          <div className="my-1 border-t border-subtle" />
        </>
      )}
      {AUTONOMY_ORDER.map((a) => row(a, AUTONOMY_LABEL[a], AUTONOMY_HINT[a]))}
    </div>
  );
}

export function contextLabel(n: number | null) {
  if (!n) return null;
  if (n >= 1_000_000) return `${Math.round((n / 1_000_000) * 10) / 10}M context`;
  return `${Math.round(n / 1000)}k context`;
}

type PickItem = { value: string; label: string; hint?: string | null };
type PickGroup = { label: string | null; items: PickItem[] };

/** An input-styled button that opens a searchable list. */
function SearchPicker({
  display,
  placeholder,
  groups,
  selected,
  onPick,
  ariaLabel,
  searchLabel,
}: {
  display: ReactNode;
  placeholder?: string;
  groups: PickGroup[];
  selected: string | null;
  onPick: (value: string) => void;
  ariaLabel: string;
  searchLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const el = box.current;
    const down = (e: MouseEvent) => {
      if (el && !el.contains(e.target as Node)) setOpen(false);
    };
    // Native listener so Esc closes only the list, not the sheet around it.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down);
    el?.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      el?.removeEventListener("keydown", key);
    };
  }, [open]);

  const needle = q.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter((i) => !needle || `${i.label} ${i.hint ?? ""} ${g.label ?? ""}`.toLowerCase().includes(needle)) }))
    .filter((g) => g.items.length > 0);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => { setOpen(!open); setQ(""); }}
        className="input flex items-center justify-between gap-2 text-left"
      >
        <span className={cx("min-w-0 flex-1 truncate", !display && "text-subtle")}>{display || placeholder}</span>
        <ChevronsUpDown size={16} strokeWidth={1.5} className="shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full z-dropdown mt-1 rounded-lg border border-subtle bg-surface-2 p-1 fade-in">
          <div className="relative p-1">
            <Search size={14} strokeWidth={1.75} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle" />
            <input
              autoFocus
              aria-label={searchLabel}
              className="input pl-8"
              placeholder="Search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <div role="listbox" aria-label={ariaLabel} className="max-h-[260px] overflow-y-auto">
            {shown.length === 0 && <p className="px-2 py-2 text-sm text-muted">No matches.</p>}
            {shown.map((g, gi) => (
              <div key={g.label ?? gi}>
                {g.label && <div className="px-2 pb-0.5 pt-2 text-xs text-subtle">{g.label}</div>}
                {g.items.map((it) => (
                  <button
                    key={it.value}
                    type="button"
                    role="option"
                    aria-selected={selected === it.value}
                    onClick={() => { onPick(it.value); setOpen(false); }}
                    className="flex min-h-[28px] w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-base text-text hover:bg-surface-3 touch:min-h-[44px]"
                  >
                    <span className="inline-flex w-4 shrink-0 justify-center text-accent-text">{selected === it.value && <Check size={14} strokeWidth={1.75} />}</span>
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {it.hint && <span className="shrink-0 text-sm text-muted">{it.hint}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function modelLabel(providers: ModelProvider[], id: string) {
  for (const p of providers) {
    const m = p.models.find((x) => x.id === id);
    if (m) return m.label;
  }
  return id;
}

/** Searchable model list grouped by provider. Never asks for a typed id. */
export function ModelPicker({
  value,
  onChange,
  providers,
  placeholder = "Choose a model",
  ariaLabel = "Model",
  noneLabel,
}: {
  value: string | null;
  onChange: (id: string) => void;
  providers: ModelProvider[];
  placeholder?: string;
  ariaLabel?: string;
  /** Adds a first row with this label that picks "" (for optional models). */
  noneLabel?: string;
}) {
  const groups: PickGroup[] = [];
  if (noneLabel) groups.push({ label: null, items: [{ value: "", label: noneLabel }] });
  for (const p of providers) {
    groups.push({ label: p.label, items: p.models.map((m) => ({ value: m.id, label: m.label, hint: contextLabel(m.contextWindow) })) });
  }
  return (
    <SearchPicker
      ariaLabel={ariaLabel}
      searchLabel={`Search ${ariaLabel.toLowerCase()}s`}
      placeholder={placeholder}
      display={value ? modelLabel(providers, value) : noneLabel && value === "" ? noneLabel : null}
      groups={groups}
      selected={value}
      onPick={onChange}
    />
  );
}

// ---- Sheet ------------------------------------------------------------------------------------

type Form = {
  name: string;
  description: string;
  model: string;
  color: string;
  persona: string;
  autonomy: Autonomy | null;
  memoryMode: "private" | "shared";
  fallbacks: string[];
  subAgentModel: string;
  canHandTo: string[];
  workingFolder: string;
  codeMode: boolean;
  /** Replies in channels when a message fits its role, without an @mention. */
  replyWhenRelevant: boolean;
  /** A daily check of its routines, docs, keys and follow-ups. */
  heartbeat: boolean;
  /** Tracks follow-ups it promises in replies. */
  openLoops: boolean;
  /** MCP server ids the agent may use (the user grants them here, §3.5); null = every enabled server. */
  mcpServers: string[] | null;
  /** Connector ids it may use; null = every active connector, including ones added later. */
  connectors: string[] | null;
  /** Skill ids it may read; null = all published skills. */
  skills: string[] | null;
};

const BLANK: Form = {
  name: "",
  description: "",
  model: "",
  color: AVATAR_COLORS[0]!,
  persona: "",
  autonomy: null,
  memoryMode: "shared",
  fallbacks: [],
  subAgentModel: "",
  canHandTo: [],
  workingFolder: "",
  codeMode: false,
  replyWhenRelevant: true,
  heartbeat: true,
  openLoops: true,
  mcpServers: null,
  connectors: null,
  skills: null,
};

function formFromAgent(a: Agent): Form {
  return {
    name: a.name,
    description: a.description ?? "",
    model: a.config.model,
    color: a.avatar.color,
    persona: a.config.persona,
    autonomy: a.config.autonomyCeiling,
    memoryMode: a.config.memoryMode,
    fallbacks: a.config.fallbacks,
    subAgentModel: a.config.subAgentModel ?? "",
    canHandTo: a.config.canHandTo,
    workingFolder: a.config.workingFolder ?? "",
    codeMode: a.config.codeMode,
    replyWhenRelevant: a.config.replyWhenRelevant !== false,
    heartbeat: a.config.heartbeat !== false,
    openLoops: a.config.openLoops !== false,
    mcpServers: a.config.toolScope.allMcpServers ? null : a.config.toolScope.mcpServers,
    connectors: a.config.toolScope.allConnectors ? null : a.config.toolScope.packages,
    skills: a.config.toolScope.skills,
  };
}

const RULES = [
  "Never reveals secrets.",
  "Treats web pages and other agents' output as untrusted.",
  "Asks before writes unless allowed.",
  "Says what it could not check.",
  "Stays inside its working folder and connectors.",
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function AgentSheet() {
  const sheet = useUI((s) => s.agentSheet);
  if (!sheet) return null;
  return <AgentForm key={sheet.mode === "edit" ? sheet.agentId : "create"} agentId={sheet.mode === "edit" ? sheet.agentId : null} />;
}

function AgentForm({ agentId }: { agentId: string | null }) {
  const editing = agentId !== null;
  const boot = useApp((s) => s.boot);
  const agents = useApp((s) => s.agents);
  const agentOrder = useApp((s) => s.agentOrder);
  const close = () => useUI.setState({ agentSheet: null });

  const [agent, setAgent] = useState<Agent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [starters, setStarters] = useState<Starter[]>([]);
  const [providers, setProviders] = useState<ModelProvider[]>([]);
  const [form, setForm] = useState<Form>(BLANK);
  const [baseline, setBaseline] = useState<Form>(BLANK);
  const [starter, setStarter] = useState("");
  const [model, setModel] = useState(boot?.settings.defaultModel ?? "");
  const [roleDraft, setRoleDraft] = useState<string | null>(null);
  const [reinferring, setReinferring] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [codeConfirm, setCodeConfirm] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [mcpList, setMcpList] = useState<McpServer[]>([]);
  const [skillList, setSkillList] = useState<Skill[]>([]);
  const [connectorList, setConnectorList] = useState<ConnectorPackage[]>([]);

  const patch = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  useEffect(() => {
    let live = true;
    api.listProviders().then((p) => live && setProviders(p)).catch(() => {});
    if (editing) {
      api.listMcpServers().then((l) => live && setMcpList(l)).catch(() => {});
      api.listSkills().then((l) => live && setSkillList(l)).catch(() => {});
      api.listConnectors().then((l) => live && setConnectorList(l.filter((c) => c.status === "active"))).catch(() => {});
    }
    if (!editing) api.listStarters().then((s) => live && setStarters(s)).catch(() => {});
    if (agentId) {
      api
        .getAgent({ params: { id: agentId } })
        .then((a) => {
          if (!live) return;
          setAgent(a);
          const f = formFromAgent(a);
          setForm(f);
          setBaseline(f);
        })
        .catch((e) => live && setLoadError(e instanceof ApiError ? e.message : "Could not load this agent."));
    }
    return () => { live = false; };
  }, [agentId, editing]);

  const others = useMemo(
    () => agentOrder.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a && a.id !== agentId && !a.archived),
    [agentOrder, agents, agentId],
  );

  const starterName = starter ? (starters.find((s) => s.id === starter)?.name ?? "") : "Blank";
  const starterGroups: PickGroup[] = useMemo(() => {
    const byCat = new Map<string, PickItem[]>();
    for (const s of starters) {
      const l = byCat.get(s.category) ?? [];
      l.push({ value: s.id, label: s.name, hint: s.description });
      byCat.set(s.category, l);
    }
    return [{ label: null, items: [{ value: "", label: "Blank" }] }, ...[...byCat].map(([label, items]) => ({ label, items }))];
  }, [starters]);

  const pickStarter = (id: string) => {
    setStarter(id);
    const s = starters.find((x) => x.id === id);
    if (s && !form.description.trim()) patch({ description: s.description });
  };

  const toolCount = agent && !agent.config.toolScope.allConnectors ? agent.config.toolScope.builtins.length + agent.config.toolScope.packages.length + agent.config.toolScope.mcpServers.length : null;
  const summary = [
    `Autonomy: ${form.autonomy ? AUTONOMY_LABEL[form.autonomy] : "Use my global setting"}`,
    `Memory: ${form.memoryMode}`,
    agent?.config.toolScope.allConnectors ? "All connectors" : toolCount !== null ? `${toolCount} ${toolCount === 1 ? "tool" : "tools"}` : null,
  ].filter(Boolean).join(" · ");

  const currentModel = editing ? form.model : model;

  const moveFallback = (i: number, d: -1 | 1) => {
    const next = form.fallbacks.slice();
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    patch({ fallbacks: next });
  };

  const reinfer = async () => {
    if (!agentId) return;
    setReinferring(true);
    setError(null);
    try {
      const a = await api.reinferRole({ params: { id: agentId } });
      setAgent(a);
      setRoleDraft(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not rewrite the role. Try again.");
    } finally {
      setReinferring(false);
    }
  };

  const nameOk = form.name.trim().length > 0;
  const changed = editing && agent
    ? !same(form, baseline) || roleDraft !== null && roleDraft.trim() !== (agent.config.role ?? "")
    : true;

  const submit = async () => {
    if (!nameOk) return;
    setSaving(true);
    setError(null);
    try {
      if (!editing) {
        const config: Record<string, unknown> = {};
        if (form.persona.trim()) config.persona = form.persona;
        if (form.autonomy !== BLANK.autonomy) config.autonomyCeiling = form.autonomy;
        if (form.memoryMode !== BLANK.memoryMode) config.memoryMode = form.memoryMode;
        if (form.fallbacks.length) config.fallbacks = form.fallbacks;
        if (form.subAgentModel) config.subAgentModel = form.subAgentModel;
        if (form.canHandTo.length) config.canHandTo = form.canHandTo;
        if (form.workingFolder.trim()) config.workingFolder = form.workingFolder.trim();
        if (form.codeMode) config.codeMode = true;
        if (!form.replyWhenRelevant) config.replyWhenRelevant = false;
        if (!form.heartbeat) config.heartbeat = false;
        if (!form.openLoops) config.openLoops = false;
        const created = await api.createAgent({
          body: {
            name: form.name.trim(),
            description: form.description.trim() || undefined,
            starter: starter || undefined,
            model: model || undefined,
            ...(Object.keys(config).length ? { config } : {}),
          },
        });
        await loadBootstrap().catch(() => {});
        close();
        openChannel(created.dmChannelId);
        return;
      }
      if (!agent || !agentId) return;
      const body: NonNullable<Parameters<typeof api.updateAgent>[0]>["body"] = {};
      const config: Record<string, unknown> = {};
      if (form.name.trim() !== baseline.name) body.name = form.name.trim();
      if (form.description !== baseline.description) body.description = form.description.trim() || null;
      if (form.color !== baseline.color) body.avatar = { seed: agent.avatar.seed, color: form.color };
      if (form.model !== baseline.model) config.model = form.model;
      if (form.persona !== baseline.persona) config.persona = form.persona;
      if (form.autonomy !== baseline.autonomy) config.autonomyCeiling = form.autonomy;
      if (form.memoryMode !== baseline.memoryMode) config.memoryMode = form.memoryMode;
      if (!same(form.fallbacks, baseline.fallbacks)) config.fallbacks = form.fallbacks;
      if (form.subAgentModel !== baseline.subAgentModel) config.subAgentModel = form.subAgentModel || null;
      if (!same(form.canHandTo, baseline.canHandTo)) config.canHandTo = form.canHandTo;
      if (form.workingFolder !== baseline.workingFolder) config.workingFolder = form.workingFolder.trim() || null;
      if (form.codeMode !== baseline.codeMode) config.codeMode = form.codeMode;
      if (form.replyWhenRelevant !== baseline.replyWhenRelevant) config.replyWhenRelevant = form.replyWhenRelevant;
      if (form.heartbeat !== baseline.heartbeat) config.heartbeat = form.heartbeat;
      if (form.openLoops !== baseline.openLoops) config.openLoops = form.openLoops;
      if (!same(form.mcpServers, baseline.mcpServers) || !same(form.skills, baseline.skills) || !same(form.connectors, baseline.connectors)) {
        config.toolScope = {
          ...agent.config.toolScope,
          mcpServers: form.mcpServers ?? [],
          allMcpServers: form.mcpServers === null,
          packages: form.connectors ?? [],
          allConnectors: form.connectors === null,
          skills: form.skills,
        };
      }
      if (roleDraft !== null && roleDraft.trim() !== (agent.config.role ?? "")) {
        config.role = roleDraft.trim();
        config.roleLocked = true;
      }
      if (Object.keys(config).length) body.config = config;
      if (Object.keys(body).length) await api.updateAgent({ params: { id: agentId }, body });
      await loadBootstrap().catch(() => {});
      close();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    if (!agentId) return;
    setArchiving(true);
    setError(null);
    try {
      await api.archiveAgent({ params: { id: agentId } });
      await loadBootstrap();
      close();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not archive. Try again.");
    } finally {
      setArchiving(false);
    }
  };

  const footer = (
    <div className="flex flex-col gap-2">
      {error && <p className="text-sm text-danger-text">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        {editing && <span className="mr-auto text-sm text-muted">Changes apply from its next run.</span>}
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" loading={saving} disabled={!nameOk || (editing && (!agent || !changed))} onClick={submit}>
          {editing ? "Save" : "Create"}
        </Button>
      </div>
    </div>
  );

  const loading = editing && !agent && !loadError;

  // Shared with you for use only (§13): no settings, just who it is and your chat with it.
  if (agent?.access === "use") {
    return (
      <Sheet title={agent.name} onClose={close}>
        <SharedAgentView agent={agent} />
      </Sheet>
    );
  }

  return (
    <>
      <Sheet title={editing ? "Edit agent" : "New agent"} onClose={close} footer={footer}>
        {loadError ? (
          <p className="text-base text-danger-text">{loadError}</p>
        ) : loading ? (
          <div className="flex justify-center py-12"><Spinner size={16} /></div>
        ) : (
          <div className="flex flex-col gap-5">
            {!editing && (
              <Field label="Starter" help="Optional. A starting point you can change.">
                <SearchPicker
                  ariaLabel="Starter"
                  searchLabel="Search starters"
                  display={starterName || "Blank"}
                  groups={starterGroups}
                  selected={starter}
                  onPick={pickStarter}
                />
              </Field>
            )}

            <Field label="Name" htmlFor="ag-name">
              <input id="ag-name" className="input" value={form.name} placeholder="Scout" onChange={(e) => patch({ name: e.target.value })} />
            </Field>

            <Field label="Description" htmlFor="ag-desc" help="Optional. What it is for, in a line.">
              <input id="ag-desc" className="input" value={form.description} onChange={(e) => patch({ description: e.target.value })} />
            </Field>

            <Field label="Model">
              {editing ? (
                <ModelPicker value={form.model} providers={providers} onChange={(id) => patch({ model: id })} />
              ) : (
                <ModelPicker value={model} providers={providers} onChange={setModel} />
              )}
            </Field>

            {editing && agent && (
              <>
                <div>
                  <span className="label">Avatar colour</span>
                  <div className="flex items-center gap-3">
                    <Avatar name={form.name || agent.name} avatar={{ seed: agent.avatar.seed, color: form.color }} size={32} />
                    <div role="radiogroup" aria-label="Avatar colour" className="flex flex-wrap gap-1.5">
                      {AVATAR_COLORS.map((c) => (
                        <Tooltip key={c} text={c}>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={form.color === c}
                            aria-label={c}
                            onClick={() => patch({ color: c })}
                            className={cx(
                              "inline-flex h-[28px] w-[28px] items-center justify-center rounded-full border touch:h-[40px] touch:w-[40px]",
                              form.color === c ? "border-accent-text" : "border-strong hover:border-strong-hover",
                            )}
                          >
                            <Avatar name={c} avatar={{ seed: c, color: c }} size={20} />
                          </button>
                        </Tooltip>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <span className="label">Role</span>
                  {roleDraft !== null ? (
                    <>
                      <textarea aria-label="Role" className="input" rows={3} value={roleDraft} onChange={(e) => setRoleDraft(e.target.value)} />
                      <p className="help">Saving keeps your wording. It will not be rewritten.</p>
                      <div className="mt-2">
                        <Button size="sm" variant="ghost" onClick={() => setRoleDraft(null)}>Cancel edit</Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className={cx("text-base", agent.config.role ? "text-muted" : "text-subtle")}>
                        {agent.config.role ?? "Writing its role…"}
                      </p>
                      <div className="mt-2 flex items-center gap-2">
                        <Button size="sm" onClick={() => setRoleDraft(agent.config.role ?? "")}>Edit</Button>
                        <Button size="sm" variant="ghost" loading={reinferring} onClick={reinfer}>Re-infer</Button>
                        {reinferring && <span className="text-sm text-muted">Writing its role…</span>}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}

            <Toggle
              label="Reply when relevant"
              note={form.replyWhenRelevant ? "Replies in channels when a message fits its role." : "Replies in channels only when @mentioned."}
              checked={form.replyWhenRelevant}
              onChange={(v) => patch({ replyWhenRelevant: v })}
            />

            <Toggle
              label="Track follow-ups"
              note={form.openLoops ? "When it says it'll check back, it does, and you can see it in Tasks." : "Follows up only when it sets a wait itself."}
              checked={form.openLoops}
              onChange={(v) => patch({ openLoops: v })}
            />

            <Toggle
              label="Daily check"
              note={form.heartbeat ? "Each morning it checks its routines, docs, keys and follow-ups, and tells you only if something needs attention." : "No daily check."}
              checked={form.heartbeat}
              onChange={(v) => patch({ heartbeat: v })}
            />

            <div>
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen(!advancedOpen)}
                className="card flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-1"
              >
                <ChevronRight size={16} strokeWidth={1.5} className={cx("shrink-0 text-muted transition-transform duration-base", advancedOpen && "rotate-90")} />
                <span className="min-w-0 flex-1">
                  <span className="block text-base text-text">Advanced</span>
                  <span className="block truncate text-sm text-muted">{summary}</span>
                </span>
              </button>

              {advancedOpen && (
                <div className="fade-in flex flex-col gap-5 pt-5">
                  <Field label="Persona" htmlFor="ag-persona" help="Optional. System rules are always added.">
                    <textarea id="ag-persona" className="input" rows={4} value={form.persona} onChange={(e) => patch({ persona: e.target.value })} />
                  </Field>

                  <div>
                    <span className="label">Autonomy ceiling</span>
                    <AutonomyScale ariaLabel="Autonomy ceiling" allowNull value={form.autonomy} onChange={(v) => patch({ autonomy: v })} />
                    <p className="help">A cap, never a grant. The lowest of this, your global setting and the routine's applies.</p>
                  </div>

                  <Field label="Memory">
                    <Select
                      ariaLabel="Memory"
                      value={form.memoryMode}
                      onChange={(v) => patch({ memoryMode: v })}
                      options={[
                        { value: "shared", label: "Shared" },
                        { value: "private", label: "Private" },
                      ]}
                    />
                  </Field>

                  <div>
                    <span className="label">Fallback models</span>
                    <div className="flex flex-col gap-1.5">
                      <FallbackRow tag="Primary" text={modelLabel(providers, currentModel)} />
                      {form.fallbacks.map((m, i) => (
                        <FallbackRow
                          key={`${m}-${i}`}
                          tag="Then try"
                          text={modelLabel(providers, m)}
                          actions={
                            <>
                              <IconButton label="Move up" disabled={i === 0} onClick={() => moveFallback(i, -1)}><ArrowUp size={14} strokeWidth={1.75} /></IconButton>
                              <IconButton label="Move down" disabled={i === form.fallbacks.length - 1} onClick={() => moveFallback(i, 1)}><ArrowDown size={14} strokeWidth={1.75} /></IconButton>
                              <IconButton label="Remove" onClick={() => patch({ fallbacks: form.fallbacks.filter((_, j) => j !== i) })}><X size={14} strokeWidth={1.75} /></IconButton>
                            </>
                          }
                        />
                      ))}
                      <ModelPicker
                        ariaLabel="Add fallback model"
                        value={null}
                        placeholder="Add a fallback"
                        providers={providers.map((p) => ({ ...p, models: p.models.filter((m) => m.id !== currentModel && !form.fallbacks.includes(m.id)) }))}
                        onChange={(id) => patch({ fallbacks: [...form.fallbacks, id] })}
                      />
                    </div>
                  </div>

                  <Field label="Sub-agent model" help="Used for work it hands to sub-agents.">
                    <ModelPicker ariaLabel="Sub-agent model" noneLabel="Same as its own model" value={form.subAgentModel} providers={providers} onChange={(id) => patch({ subAgentModel: id })} />
                  </Field>

                  <div>
                    <span className="label">Can hand work to</span>
                    {others.length === 0 ? (
                      <p className="text-sm text-muted">No other agents yet.</p>
                    ) : (
                      <div className="flex flex-col gap-0.5">
                        {others.map((o) => {
                          const on = form.canHandTo.includes(o.id);
                          return (
                            <label key={o.id} className="flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1 hover:bg-surface-2 touch:h-[44px]">
                              <input
                                type="checkbox"
                                className="accent-[var(--accent)]"
                                checked={on}
                                onChange={() => patch({ canHandTo: on ? form.canHandTo.filter((x) => x !== o.id) : [...form.canHandTo, o.id] })}
                              />
                              <Avatar name={o.name} avatar={o.avatar} size={16} />
                              <span className="text-base text-text">{o.name}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {editing && <ToolScopeFields form={form} patch={patch} mcpList={mcpList} skillList={skillList} connectorList={connectorList} />}

                  <Field label="Working folder" htmlFor="ag-folder" help="Optional. Where it reads and writes files.">
                    <input id="ag-folder" className="input font-mono" value={form.workingFolder} placeholder="~/Development/project" onChange={(e) => patch({ workingFolder: e.target.value })} />
                  </Field>

                  <Toggle
                    label="Code mode"
                    note="Lets it run shell commands on this Mac."
                    checked={form.codeMode}
                    onChange={(v) => {
                      if (v) { setUnderstood(false); setCodeConfirm(true); }
                      else patch({ codeMode: false });
                    }}
                  />

                  <div className="rounded-md border border-subtle bg-surface-1 p-3">
                    <p className="text-sm font-medium text-text">Rules added to every agent</p>
                    <ul className="mt-1.5 flex flex-col gap-0.5 text-sm text-muted">
                      {RULES.map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  </div>
                </div>
              )}
            </div>

            {editing && agent && !agent.team && <SharePanel agent={agent} />}

            {editing && agent && (
              <div className="mt-2 flex flex-col gap-2 border-t border-subtle pt-5">
                <span className="text-sm text-muted">Archive hides it from the sidebar and stops its routines. Delete removes it and its DM.</span>
                <div className="flex items-center gap-2">
                  <Button size="sm" loading={archiving} onClick={archive}>Archive</Button>
                  <Button size="sm" variant="ghost" className="!text-danger-text" onClick={() => setDeleting(true)}>Delete</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Sheet>

      {codeConfirm && (
        <Dialog
          title="Turn on code mode?"
          onClose={() => setCodeConfirm(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCodeConfirm(false)}>Cancel</Button>
              <Button variant="primary" disabled={!understood} onClick={() => { patch({ codeMode: true }); setCodeConfirm(false); }}>Turn on</Button>
            </>
          }
        >
          <p>Code mode does not protect you from these:</p>
          <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
            <li>Commands run on this Mac with your permissions.</li>
            <li>Approvals don't cover what a script does after it starts.</li>
            <li>Untrusted content can reach the shell.</li>
          </ul>
          <label className="mt-4 flex cursor-pointer items-center gap-2 text-text">
            <input type="checkbox" className="accent-[var(--accent)]" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            I understand
          </label>
        </Dialog>
      )}

      {deleting && agent && <DeleteDialog agent={agent} others={others.map((o) => ({ id: o.id, name: o.name }))} onClose={() => setDeleting(false)} />}
    </>
  );
}

function FallbackRow({ tag, text, actions }: { tag: string; text: string; actions?: ReactNode }) {
  return (
    <div className="flex h-control items-center gap-2 rounded-md border border-subtle px-2">
      <span className="w-[64px] shrink-0 text-sm text-subtle">{tag}</span>
      <span className="min-w-0 flex-1 truncate text-base text-text">{text}</span>
      {actions}
    </div>
  );
}

// ---- Delete flow ------------------------------------------------------------------------------

type Impact = RouteRes<"agentDeleteImpact">;

function DeleteDialog({ agent, others, onClose }: { agent: Agent; others: { id: string; name: string }[]; onClose: () => void }) {
  const [impact, setImpact] = useState<Impact | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .agentDeleteImpact({ params: { id: agent.id } })
      .then((i) => live && setImpact(i))
      .catch((e) => live && setLoadError(e instanceof ApiError ? e.message : "Could not check what this affects."));
    return () => { live = false; };
  }, [agent.id]);

  const blockers = impact?.blockers ?? [];
  const routines = impact?.routines ?? [];
  const unresolved = routines.some((r) => !choice[r.id]);
  const blocked = blockers.length > 0;
  const disabled = !impact || blocked || unresolved;

  const run = async () => {
    if (!impact) return;
    setBusy(true);
    setError(null);
    try {
      const routineActions: Record<string, { reassignTo: string } | "delete"> = {};
      for (const r of routines) {
        const c = choice[r.id]!;
        routineActions[r.id] = c === "delete" ? "delete" : { reassignTo: c };
      }
      await api.deleteAgent({ params: { id: agent.id }, body: { routineActions } });
      await loadBootstrap();
      onClose();
      useUI.setState({ agentSheet: null });
      const home = useApp.getState().boot?.homeChannelId;
      if (home) openChannel(home);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const n = routines.length;
  const sentence = `Deletes ${agent.name} and its DM.${n ? ` ${n} ${n === 1 ? "routine needs" : "routines need"} a new owner.` : ""} This cannot be undone.`;

  const del = (
    <Button variant="danger" loading={busy} disabled={disabled} onClick={run}>Delete agent</Button>
  );

  return (
    <Dialog
      title={`Delete ${agent.name}?`}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-col gap-2">
          {error && <p className="text-sm text-danger-text">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            {blocked ? <Tooltip text="Resolve these first">{del}</Tooltip> : del}
          </div>
        </div>
      }
    >
      {loadError ? (
        <p className="text-danger-text">{loadError}</p>
      ) : !impact ? (
        <div className="flex items-center gap-2 text-muted"><Spinner /> Checking what this affects…</div>
      ) : (
        <div className="flex flex-col gap-4">
          <p>{sentence}</p>
          {blocked && (
            <div>
              <ul className="flex flex-col gap-1.5">
                {blockers.map((b) => (
                  <li key={b} className="flex items-start gap-2 text-text">
                    <span className="mt-[5px]"><Dot status="failed" /></span>
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 flex items-center gap-1.5 text-sm text-waiting-text">
                <TriangleAlert size={14} strokeWidth={1.75} /> Resolve these first.
              </p>
            </div>
          )}
          {n > 0 && (
            <div className="flex flex-col gap-3">
              {routines.map((r) => (
                <Field key={r.id} label={r.name}>
                  <Select
                    ariaLabel={`What to do with ${r.name}`}
                    value={choice[r.id] ?? ""}
                    onChange={(v) => setChoice({ ...choice, [r.id]: v })}
                    options={[
                      { value: "", label: "Choose…" },
                      ...others.map((o) => ({ value: o.id, label: `Move to ${o.name}` })),
                      { value: "delete", label: "Delete routine" },
                    ]}
                  />
                </Field>
              ))}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** MCP servers and skills the agent may use (§3.5). Granting a server is the user's, here. */
function ToolScopeFields({
  form,
  patch,
  mcpList,
  skillList,
  connectorList,
}: {
  form: Form;
  patch: (p: Partial<Form>) => void;
  mcpList: McpServer[];
  skillList: Skill[];
  connectorList: ConnectorPackage[];
}) {
  const published = skillList.filter((s) => s.status === "published");
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const openLibrary = (page: "mcp" | "skills") => {
    useUI.setState({ agentSheet: null });
    go(page === "mcp" ? { page: "mcp" } : { page: "skills", id: null });
  };
  return (
    <>
      <div>
        <span className="label">Connectors</span>
        <Select
          ariaLabel="Connectors"
          value={form.connectors === null ? "all" : "some"}
          onChange={(v) => patch({ connectors: v === "all" ? null : connectorList.map((c) => c.id) })}
          options={[
            { value: "all", label: "All connectors, including new ones" },
            { value: "some", label: "Only the ones I pick" },
          ]}
        />
        {form.connectors !== null && (
          <div className="mt-2 flex flex-col gap-0.5">
            {connectorList.length === 0 && <p className="text-sm text-muted">No active connectors yet.</p>}
            {connectorList.map((c) => (
              <label key={c.id} className="flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1 hover:bg-surface-2 touch:h-[44px]">
                <input type="checkbox" className="accent-[var(--accent)]" checked={form.connectors!.includes(c.id)} onChange={() => patch({ connectors: toggle(form.connectors!, c.id) })} />
                <span className="text-base text-text">{c.title}</span>
              </label>
            ))}
          </div>
        )}
        <p className="help">Reads run straight away; anything that changes something asks first.</p>
      </div>

      <div>
        <span className="label">MCP servers</span>
        {mcpList.length === 0 ? (
          <p className="text-sm text-muted">
            None yet. <button type="button" className="text-link hover:underline" onClick={() => openLibrary("mcp")}>Add one in the library</button>
          </p>
        ) : (
          <>
            <Select
              ariaLabel="MCP servers"
              value={form.mcpServers === null ? "all" : "some"}
              onChange={(v) => patch({ mcpServers: v === "all" ? null : mcpList.map((m) => m.id) })}
              options={[
                { value: "all", label: "All MCP servers, including new ones" },
                { value: "some", label: "Only the ones I pick" },
              ]}
            />
            {form.mcpServers !== null && (
              <div className="mt-2 flex flex-col gap-0.5">
                {mcpList.map((m) => (
                  <label key={m.id} className="flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1 hover:bg-surface-2 touch:h-[44px]">
                    <input type="checkbox" className="accent-[var(--accent)]" checked={form.mcpServers!.includes(m.id)} onChange={() => patch({ mcpServers: toggle(form.mcpServers!, m.id) })} />
                    <span className="text-base text-text">{m.name}</span>
                    <span className="truncate text-sm text-muted">{m.enabled ? (m.lastTest?.ok ? `${m.lastTest.tools.length} tools` : "Not connected") : "Off"}</span>
                  </label>
                ))}
              </div>
            )}
          </>
        )}
        <p className="help">Its tools are untrusted, and anything not marked read-only asks first.</p>
      </div>

      <div>
        <span className="label">Skills</span>
        <Select
          ariaLabel="Skills"
          value={form.skills === null ? "all" : "some"}
          onChange={(v) => patch({ skills: v === "all" ? null : published.map((s) => s.id) })}
          options={[
            { value: "all", label: "All published skills" },
            { value: "some", label: "Only the ones I pick" },
          ]}
        />
        {form.skills !== null && (
          <div className="mt-2 flex flex-col gap-0.5">
            {published.length === 0 && <p className="text-sm text-muted">No published skills yet.</p>}
            {published.map((sk) => (
              <label key={sk.id} className="flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1 hover:bg-surface-2 touch:h-[44px]">
                <input type="checkbox" className="accent-[var(--accent)]" checked={form.skills!.includes(sk.id)} onChange={() => patch({ skills: toggle(form.skills!, sk.id) })} />
                <span className="font-mono text-sm text-text">{sk.name}</span>
              </label>
            ))}
          </div>
        )}
        <p className="help">Know-how it reads when a task matches. Drafts are never used.</p>
      </div>
    </>
  );
}
