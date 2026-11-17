import { whenWords } from "../lib/cron";
import { useEffect, useMemo, useState } from "react";
import type { Autonomy, ConnectorPackage, Initiative, Routine, Trigger } from "@innbot/shared";
import { api } from "../lib/api";
import { putRoutine, useApp } from "../store/app";
import { useUI } from "../store/ui";
import { Button, Dialog, Disclosure, Field, Select, Sheet, Toggle, cx } from "./ui";

type Kind = "repeating" | "once" | "events" | "webhook";

const KINDS: { value: Kind; label: string }[] = [
  { value: "repeating", label: "Repeating" },
  { value: "once", label: "Once" },
  { value: "events", label: "On events" },
  { value: "webhook", label: "Webhook" },
];

const PRESETS: { value: string; label: string; cron: string }[] = [
  { value: "hour", label: "Every hour", cron: "0 * * * *" },
  { value: "day", label: "Every day at 8:00 AM", cron: "0 8 * * *" },
  { value: "weekdays", label: "Weekdays at 8:00 AM", cron: "0 8 * * 1-5" },
  { value: "mon", label: "Mondays at 9:00 AM", cron: "0 9 * * 1" },
  { value: "fri", label: "Fridays at 4:00 PM", cron: "0 16 * * 5" },
  { value: "custom", label: "Custom cron", cron: "" },
];

const INITIATIVES: { value: Initiative; label: string }[] = [
  { value: "silent", label: "Silent: post nothing unless asked" },
  { value: "digest", label: "Digest: bundle into a digest" },
  { value: "notify", label: "Notify: post and notify" },
  { value: "interrupt", label: "Interrupt: notify even in quiet hours" },
];

const AUTONOMY: { value: Autonomy | "inherit"; label: string }[] = [
  { value: "inherit", label: "Use agent's setting" },
  { value: "read_only", label: "Read only" },
  { value: "ask_first", label: "Ask first" },
  { value: "code", label: "Code" },
  { value: "mostly", label: "Mostly" },
  { value: "full", label: "Full" },
];

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function presetFor(cron: string) {
  return PRESETS.find((p) => p.cron && p.cron === cron)?.value ?? "custom";
}

function toLocalInput(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const numOrNull = (s: string) => {
  const n = Number(s);
  return s.trim() === "" || !Number.isFinite(n) ? null : n;
};

export function RoutineEditor() {
  const editor = useUI((s) => s.routineEditor);
  if (!editor) return null;
  return <EditorSheet key={editor.routineId ?? "new"} routineId={editor.routineId} agentId={editor.agentId} channelId={editor.channelId} />;
}

function EditorSheet({ routineId, agentId, channelId }: { routineId: string | null; agentId?: string; channelId?: string }) {
  const existing: Routine | undefined = useApp((s) => (routineId ? s.routines[routineId] : undefined));
  const agentsMap = useApp((s) => s.agents);
  const channelsMap = useApp((s) => s.channels);
  const agents = useMemo(() => Object.values(agentsMap).filter((a) => !a.archived), [agentsMap]);
  const channels = useMemo(
    () => Object.values(channelsMap).filter((c) => !c.archived && (c.kind === "home" || c.kind === "dm" || c.kind === "topic")),
    [channelsMap],
  );
  const close = () => useUI.setState({ routineEditor: null });

  const initialTrigger: Trigger = existing?.trigger ?? { type: "repeating", cron: "0 8 * * 1-5", timezone: tz() };
  const [name, setName] = useState(existing?.name ?? "");
  const [prompt, setPrompt] = useState(existing?.prompt ?? "");
  const [kind, setKind] = useState<Kind>(initialTrigger.type);
  const [cron, setCron] = useState(initialTrigger.type === "repeating" ? initialTrigger.cron : "0 8 * * 1-5");
  const [preset, setPreset] = useState(initialTrigger.type === "repeating" ? presetFor(initialTrigger.cron) : "weekdays");
  const [at, setAt] = useState(initialTrigger.type === "once" ? toLocalInput(initialTrigger.at) : "");
  const [pkgId, setPkgId] = useState(initialTrigger.type === "events" ? initialTrigger.packageId : "");
  const [watch, setWatch] = useState(initialTrigger.type === "events" ? initialTrigger.watch : "");
  const [params, setParams] = useState<Record<string, string>>(initialTrigger.type === "events" ? initialTrigger.params ?? {} : {});
  const [owner, setOwner] = useState(existing?.agentId ?? agentId ?? agents.find((a) => a.isDefault)?.id ?? agents[0]?.id ?? "");
  const [postTo, setPostTo] = useState(
    existing?.postToChannelId ?? channelId ?? (owner ? agentsMap[owner]?.dmChannelId : undefined) ?? channels[0]?.id ?? "",
  );
  const [also, setAlso] = useState((existing?.alsoSendTo ?? []).join(", "));
  const [initiative, setInitiative] = useState<Initiative>(existing?.initiative ?? "digest");
  const [qhOn, setQhOn] = useState(!!existing?.quietHours);
  const [qhStart, setQhStart] = useState(existing?.quietHours?.start ?? "22:00");
  const [qhEnd, setQhEnd] = useState(existing?.quietHours?.end ?? "07:00");
  const [urgent, setUrgent] = useState(existing?.urgent ?? false);
  const [runsPerDay, setRunsPerDay] = useState(existing?.caps.runsPerDay?.toString() ?? "");
  const [usdPerDay, setUsdPerDay] = useState(existing?.caps.usdPerDay?.toString() ?? "");
  const [tokensPerRun, setTokensPerRun] = useState(existing?.caps.tokensPerRun?.toString() ?? "");
  const [gate, setGate] = useState(existing?.gate ?? "");
  const [autonomy, setAutonomy] = useState<Autonomy | "inherit">(existing?.autonomy ?? "inherit");

  const [connectors, setConnectors] = useState<ConnectorPackage[]>([]);
  const [preview, setPreview] = useState<{ text: string; first: string | null } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null);

  useEffect(() => {
    if (kind !== "events") return;
    let live = true;
    api
      .listConnectors()
      .then((l) => live && setConnectors(l.filter((c) => c.status === "active" && c.manifest.watches.length > 0)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [kind]);

  const watches = connectors.find((c) => c.id === pkgId)?.manifest.watches ?? [];
  const paramFields = watchParams(watches.find((w) => w.name === watch)?.params);

  const trigger: Trigger | null = useMemo(() => {
    switch (kind) {
      case "repeating":
        return cron.trim() ? { type: "repeating", cron: cron.trim(), timezone: tz() } : null;
      case "once": {
        const d = at ? new Date(at) : null;
        return d && !Number.isNaN(d.getTime()) ? { type: "once", at: d.toISOString(), timezone: tz() } : null;
      }
      case "events": {
        if (!pkgId || !watch) return null;
        // Wait for the watch's required settings before previewing or saving.
        if (paramFields.some((f) => f.required && !params[f.name]?.trim())) return null;
        const filled = Object.fromEntries(Object.entries(params).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
        return { type: "events", packageId: pkgId, watch, ...(Object.keys(filled).length ? { params: filled } : {}) };
      }
      case "webhook":
        return { type: "webhook" };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, cron, at, pkgId, watch, params, connectors]);

  useEffect(() => {
    if (!trigger || trigger.type === "webhook") {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api
        .previewSchedule({ body: { trigger } })
        .then((p) => {
          if (!live) return;
          setPreview({ text: p.text, first: p.next[0] ?? null });
          setPreviewError(null);
        })
        .catch((e: unknown) => {
          if (!live) return;
          setPreview(null);
          setPreviewError(e instanceof Error ? e.message : "Could not read that schedule.");
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [trigger]);

  const channelLabel = (c: (typeof channels)[number]) =>
    c.kind === "home" ? "Home" : c.kind === "dm" ? (c.agentId && agentsMap[c.agentId]?.name) || c.title : `#${c.slug ?? c.title}`;


  const save = async () => {
    setError(null);
    if (!prompt.trim()) return setError("Say what the routine should do.");
    if (!trigger) return setError("Finish the trigger first.");
    if (!owner) return setError("Choose who does it.");
    if (!postTo) return setError("Choose where results post.");
    const body = {
      agentId: owner,
      name: name.trim() || prompt.trim().slice(0, 40),
      prompt: prompt.trim(),
      trigger,
      postToChannelId: postTo,
      alsoSendTo: also.split(",").map((s) => s.trim()).filter(Boolean),
      initiative,
      quietHours: qhOn ? { start: qhStart, end: qhEnd } : null,
      urgent,
      gate: gate.trim() || null,
      caps: { runsPerDay: numOrNull(runsPerDay), usdPerDay: numOrNull(usdPerDay), tokensPerRun: numOrNull(tokensPerRun) },
      autonomy: autonomy === "inherit" ? null : autonomy,
    };
    setSaving(true);
    try {
      if (routineId) {
        putRoutine(await api.updateRoutine({ params: { id: routineId }, body }));
        close();
      } else {
        const res = await api.createRoutine({ body });
        putRoutine(res.routine);
        if (res.webhookSecret && res.routine.webhook) {
          setSecret({ url: res.routine.webhook.url, secret: res.webhookSecret });
          setSaving(false);
          return;
        }
        close();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the routine.");
      setSaving(false);
    }
  };

  return (
    <>
      <Sheet
        title={routineId ? "Edit routine" : "New routine"}
        onClose={close}
        footer={
          <div>
            {error && <p className="mb-2 text-sm text-danger-text">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button variant="primary" loading={saving} onClick={() => void save()}>
                Save
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-5">
          <Field label="What to do" htmlFor="rt-prompt">
            <textarea id="rt-prompt" className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Summarise new issues and flag anything urgent." />
          </Field>
          <Field label="Name" htmlFor="rt-name">
            <input id="rt-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning issues" />
          </Field>

          <Field label="Trigger">
            <div role="radiogroup" aria-label="Trigger" className="inline-flex rounded-md border border-strong p-0.5">
              {KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.value}
                  onClick={() => setKind(k.value)}
                  className={cx(
                    "h-[26px] rounded-sm px-3 text-sm transition-colors duration-fast",
                    kind === k.value ? "bg-surface-3 text-text" : "text-muted hover:text-text",
                  )}
                >
                  {k.label}
                </button>
              ))}
            </div>
            <div className="mt-3 flex flex-col gap-3">
              {kind === "repeating" && (
                <>
                  <Select
                    ariaLabel="Schedule"
                    value={preset}
                    options={PRESETS.map((p) => ({ value: p.value, label: p.label }))}
                    onChange={(v) => {
                      setPreset(v);
                      const p = PRESETS.find((x) => x.value === v);
                      if (p?.cron) setCron(p.cron);
                    }}
                  />
                  {preset === "custom" && (
                    <input className="input font-mono" aria-label="Cron expression" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 8 * * 1-5" />
                  )}
                </>
              )}
              {kind === "once" && <input type="datetime-local" className="input" aria-label="Run at" value={at} onChange={(e) => setAt(e.target.value)} />}
              {kind === "events" && (
                <>
                  <Select
                    ariaLabel="Connector"
                    value={pkgId}
                    options={[{ value: "", label: "Choose a connector" }, ...connectors.map((c) => ({ value: c.id, label: c.title }))]}
                    onChange={(v) => {
                      setPkgId(v);
                      const only = connectors.find((c) => c.id === v)?.manifest.watches;
                      setWatch(only?.length === 1 ? only[0]!.name : "");
                      setParams({});
                    }}
                  />
                  {pkgId && watches.length > 1 && (
                    <Select
                      ariaLabel="Watch for"
                      value={watch}
                      options={[{ value: "", label: "Choose what to watch for" }, ...watches.map((w) => ({ value: w.name, label: w.description }))]}
                      onChange={(v) => {
                        setWatch(v);
                        setParams({});
                      }}
                    />
                  )}
                  {pkgId && watches.length === 1 && <p className="text-sm text-muted">{watches[0]!.description}</p>}
                  {paramFields.map((f) => (
                    <Field key={f.name} label={f.label} htmlFor={`rt-param-${f.name}`}>
                      <input
                        id={`rt-param-${f.name}`}
                        className="input"
                        value={params[f.name] ?? ""}
                        onChange={(e) => setParams((p) => ({ ...p, [f.name]: e.target.value }))}
                        placeholder={f.required ? "" : "Optional"}
                      />
                    </Field>
                  ))}
                  {connectors.length === 0 && <p className="text-sm text-muted">No active connector has anything to watch yet.</p>}
                </>
              )}
              {kind === "webhook" && <p className="text-sm text-muted">The address and secret are shown once after saving.</p>}
              {(preview || previewError) && (
                <p className={cx("text-sm", previewError ? "text-danger-text" : "text-muted")}>
                  {previewError ?? `${preview?.text}${preview?.first ? ` · Next: ${nextWords(preview.first)}` : ""}`}
                </p>
              )}
            </div>
          </Field>

          <Field label="Done by" htmlFor="rt-agent">
            <Select ariaLabel="Done by" value={owner} options={agents.map((a) => ({ value: a.id, label: a.name }))} onChange={setOwner} />
          </Field>
          <Field label="Post to">
            <Select ariaLabel="Post to" value={postTo} options={channels.map((c) => ({ value: c.id, label: channelLabel(c) }))} onChange={setPostTo} />
          </Field>
          <Field label="Also send to" help="Comma-separated. Optional.">
            <input className="input" aria-label="Also send to" value={also} onChange={(e) => setAlso(e.target.value)} />
          </Field>
          <Field label="Initiative">
            <Select ariaLabel="Initiative" value={initiative} options={INITIATIVES} onChange={setInitiative} />
          </Field>

          <Disclosure summary="More" summaryClass="text-sm">
            <div className="mt-4 flex flex-col gap-5">
              <Toggle checked={qhOn} onChange={setQhOn} label="Own quiet hours" note="Otherwise the global quiet hours apply." />
              {qhOn && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Start" htmlFor="rt-qs">
                    <input id="rt-qs" type="time" className="input" value={qhStart} onChange={(e) => setQhStart(e.target.value)} />
                  </Field>
                  <Field label="End" htmlFor="rt-qe">
                    <input id="rt-qe" type="time" className="input" value={qhEnd} onChange={(e) => setQhEnd(e.target.value)} />
                  </Field>
                </div>
              )}
              <Toggle checked={urgent} onChange={setUrgent} label="Urgent" note="Results can break through quiet hours." />
              <div className="grid grid-cols-3 gap-3">
                <Field label="Runs per day" htmlFor="rt-rpd">
                  <input id="rt-rpd" type="number" min={0} className="input" value={runsPerDay} onChange={(e) => setRunsPerDay(e.target.value)} />
                </Field>
                <Field label="$ per day" htmlFor="rt-usd">
                  <input id="rt-usd" type="number" min={0} step="0.01" className="input" value={usdPerDay} onChange={(e) => setUsdPerDay(e.target.value)} />
                </Field>
                <Field label="Tokens per run" htmlFor="rt-tpr">
                  <input id="rt-tpr" type="number" min={0} className="input" value={tokensPerRun} onChange={(e) => setTokensPerRun(e.target.value)} />
                </Field>
              </div>
              <Field label="Gate" help="Only post when this is true. Leave empty to always post." htmlFor="rt-gate">
                <input id="rt-gate" className="input" value={gate} onChange={(e) => setGate(e.target.value)} />
              </Field>
              <Field label="Autonomy">
                <Select ariaLabel="Autonomy" value={autonomy} options={AUTONOMY} onChange={setAutonomy} />
              </Field>
            </div>
          </Disclosure>
        </div>
      </Sheet>
      {secret && (
        <Dialog
          title="Webhook created"
          onClose={close}
          footer={
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          }
        >
          <div className="flex flex-col gap-4">
            <CopyField label="Address" value={secret.url} />
            <CopyField label="Secret" value={secret.secret} />
            <p className="text-sm text-muted">
              POST to the address. Sign the body: <span className="font-mono">x-innbot-timestamp</span> (unix seconds) and{" "}
              <span className="font-mono">x-innbot-signature: v1=</span>HMAC-SHA256 of "timestamp.body" with the secret. Or send the secret in{" "}
              <span className="font-mono">x-innbot-secret</span>. Repeats of a delivery are ignored.
            </p>
            <p className="text-sm text-waiting-text">Shown once. Copy it now.</p>
          </div>
        </Dialog>
      )}
    </>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex items-center gap-2">
        <input readOnly className="input font-mono" value={value} onFocus={(e) => e.currentTarget.select()} aria-label={label} />
        <Button
          size="sm"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(value)
              .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
              .catch(() => undefined);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

/** Inputs for a watch's params, from its JSON Schema: label from the description, else the name. */
function watchParams(schema: Record<string, unknown> | undefined): { name: string; label: string; required: boolean }[] {
  const props = (schema?.properties ?? {}) as Record<string, { description?: unknown }>;
  const required = Array.isArray(schema?.required) ? (schema.required as unknown[]) : [];
  return Object.entries(props).map(([name, p]) => ({
    name,
    label: typeof p?.description === "string" && p.description ? p.description : name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
    required: required.includes(name),
  }));
}

/** SchedulePreview.next may be ISO dates or already-worded strings; accept both. */
function nextWords(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : whenWords(d);
}
