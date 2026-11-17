// Inline "Connect a model" card (spec §14). Used in the conversation and in Settings › Models.
import { useState } from "react";
import { Check, ClipboardPaste, Eye, EyeOff } from "lucide-react";
import type { ModelProvider } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { loadBootstrap } from "../store/app";
import { Button, Disclosure, Field, Select } from "./ui";

type Kind = ModelProvider["kind"];

const PRESETS: { kind: Kind; label: string }[] = [
  { kind: "openrouter", label: "OpenRouter" },
  { kind: "anthropic", label: "Anthropic" },
  { kind: "openai", label: "OpenAI" },
  { kind: "openai_compatible", label: "OpenAI-compatible" },
];

/** Password input with Show and Paste. Paste reads the clipboard only on click. */
export function SecretInput({
  value,
  onChange,
  placeholder,
  id,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  id?: string;
  ariaLabel?: string;
}) {
  const [show, setShow] = useState(false);
  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) onChange(t.trim());
    } catch {
      /* clipboard may be blocked; the user can paste by hand */
    }
  };
  return (
    <div className="flex items-center gap-1">
      <input
        id={id}
        aria-label={ariaLabel}
        type={show ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        className="input min-w-0 flex-1 font-mono"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button size="sm" variant="ghost" icon={<ClipboardPaste size={14} strokeWidth={1.75} />} onClick={paste}>
        Paste
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={show}
        icon={show ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
        onClick={() => setShow(!show)}
      >
        {show ? "Hide" : "Show"}
      </Button>
    </div>
  );
}

export function ModelSetup({ onDone }: { onDone?: () => void }) {
  const [kind, setKind] = useState<Kind>("openrouter");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; provider: ModelProvider | null; detail?: string } | null>(null);
  const [model, setModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const label = PRESETS.find((p) => p.kind === kind)!.label;
  const compat = kind === "openai_compatible";
  const canCheck = apiKey.trim().length > 0 && (!compat || baseUrl.trim().length > 0);

  const check = async () => {
    setChecking(true);
    setResult(null);
    setSaveError(null);
    try {
      const r = await api.saveProvider({
        body: { kind, label, baseUrl: compat ? baseUrl.trim() : null, apiKey: apiKey.trim() },
      });
      setResult(r);
      if (r.ok) {
        setApiKey("");
        setModel(r.provider?.models[0]?.id ?? "");
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      setResult({ ok: false, message: `Could not reach ${label}.`, provider: null, detail });
    } finally {
      setChecking(false);
    }
  };

  const useModel = async () => {
    if (!model) return;
    setSaving(true);
    setSaveError(null);
    try {
      await api.updateSettings({ body: { defaultModel: model } });
      await loadBootstrap();
      onDone?.();
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : "Could not save the model. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const models = result?.ok ? (result.provider?.models ?? []) : [];

  return (
    <div className="rounded-lg border border-strong bg-bg p-4">
      <h3 className="text-md font-medium text-text">Connect a model</h3>
      <p className="mt-0.5 text-sm text-muted">Agents need a model to think with. Your key stays on this server.</p>

      <div className="mt-4 flex flex-col gap-4">
        <div role="radiogroup" aria-label="Provider" className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.kind}
              type="button"
              role="radio"
              aria-checked={kind === p.kind}
              onClick={() => { setKind(p.kind); setResult(null); }}
              className={`inline-flex h-control items-center gap-1.5 rounded-md border px-3 text-base ${
                kind === p.kind ? "border-accent-text bg-accent-soft text-text" : "border-strong text-muted hover:text-text"
              }`}
            >
              {kind === p.kind && <Check size={14} strokeWidth={1.75} className="text-accent-text" />}
              {p.label}
            </button>
          ))}
        </div>

        {compat && (
          <Field label="Base URL" htmlFor="ms-base">
            <input id="ms-base" className="input font-mono" value={baseUrl} placeholder="https://api.example.com/v1" onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
        )}

        <Field label="API key" htmlFor="ms-key">
          <SecretInput id="ms-key" value={apiKey} onChange={setApiKey} placeholder="Paste your key" />
        </Field>

        <div className="flex items-center gap-3">
          <Button variant={result?.ok ? "secondary" : "primary"} loading={checking} disabled={!canCheck} onClick={check}>
            Check key
          </Button>
          {result?.ok && (
            <span className="inline-flex items-center gap-1.5 text-base text-accent-text">
              <Check size={16} strokeWidth={1.5} />
              {result.message}
            </span>
          )}
        </div>

        {result && !result.ok && (
          <div>
            <p className="text-base text-danger-text">{result.message}</p>
            {result.detail && (
              <Disclosure summary="Show details" className="mt-1" summaryClass="text-sm">
                <pre className="mt-1 whitespace-pre-wrap rounded-md border border-subtle bg-surface-1 p-2 font-mono text-sm text-muted">{result.detail}</pre>
              </Disclosure>
            )}
          </div>
        )}

        {result?.ok && models.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-subtle pt-4">
            <Field label="Model" htmlFor="ms-model">
              <Select
                value={model}
                onChange={setModel}
                ariaLabel="Model"
                options={models.map((m) => ({ value: m.id, label: m.label }))}
              />
            </Field>
            {saveError && <p className="text-sm text-danger-text">{saveError}</p>}
            <div>
              <Button variant="primary" loading={saving} disabled={!model} onClick={useModel}>
                Use this model
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
