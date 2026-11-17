import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Clipboard, Eye, EyeOff, KeyRound, ShieldAlert, X } from "lucide-react";
import type { Approval, ApprovalScope, SecretRequest } from "@innbot/shared";
import { api } from "../../lib/api";
import { useApp } from "../../store/app";
import { Avatar, Button, Disclosure, EffectTag, Menu, cx } from "../ui";
import { toast } from "../Toasts";
import { approvalKey } from "../../lib/rules";

const SCOPE_WORD: Record<ApprovalScope, string> = {
  once: "Allow once",
  run: "Allow for this run",
  conversation: "Allow for this conversation",
  always: "Always allow this",
};
const SCOPE_NOTE: Record<ApprovalScope, string> = {
  once: "Only this call.",
  run: "Same tool until this run ends.",
  conversation: "Same tool in this conversation, until a new topic.",
  always: "This tool on this account, from now on. Change it in Settings.",
};

const LEARNED_NOTE = "Always covers this tool on the same target, with any input. You can revoke it in Settings.";

async function answer(a: Approval, decision: "approve" | "deny", scope?: ApprovalScope) {
  try {
    const res = await api.answerApproval({ params: { id: a.id }, body: { decision, scope } });
    // Apply right away; the stream will confirm.
    useApp.setState((s) => {
      const t = s.timelines[res.channelId];
      if (!t) return s;
      return { timelines: { ...s.timelines, [res.channelId]: { ...t, approvals: t.approvals.map((x) => (x.id === res.id ? res : x)) } } };
    });
  } catch {
    toast({ kind: "error", text: "Couldn't send your answer. Try again." });
  }
}

export function answerApproval(a: Approval, decision: "approve" | "deny", scope?: ApprovalScope) {
  return answer(a, decision, scope);
}

function InputBlock({ input }: { input: unknown }) {
  return (
    <Disclosure summary={<span className="text-sm">Show input</span>}>
      <pre className="mt-2 max-h-[240px] overflow-auto rounded-md border border-subtle bg-surface-1 p-2 font-mono text-xs text-muted">
        {JSON.stringify(input, null, 2)}
      </pre>
    </Disclosure>
  );
}

function Outcome({ a }: { a: Approval }) {
  const text =
    a.status === "approved"
      ? `${a.answeredScope === "once" || !a.answeredScope ? "Allowed once" : SCOPE_WORD[a.answeredScope].replace("Allow ", "Allowed ").replace("Always allow this", "Always allowed")}`
      : a.status === "denied"
        ? "Denied"
        : a.status === "queued"
          ? "Moved to your outbox"
          : "Expired";
  return (
    <div className="flex h-row items-center gap-2 rounded-lg border border-subtle px-3 text-sm text-muted">
      {a.status === "approved" ? <Check size={14} strokeWidth={1.75} className="text-accent-text" /> : <X size={14} strokeWidth={1.75} />}
      <span>{text}</span>
      <span className="text-subtle">·</span>
      <span className="font-mono">{a.tool}</span>
      <span className="min-w-0 truncate text-subtle">{a.summary}</span>
    </div>
  );
}

export function ApprovalCard({ approval: a }: { approval: Approval }) {
  const agent = useApp((s) => s.agents[a.askingAgentId]);
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  if (a.status !== "pending") return <Outcome a={a} />;

  const go = async (decision: "approve" | "deny", scope?: ApprovalScope) => {
    setBusy(true);
    await answer(a, decision, scope);
    setBusy(false);
  };
  // Learned: the user keeps allowing this target once, so "Always allow this" sits next to Allow once.
  const learned = !!a.suggestAlways && a.allowedScopes.includes("always");
  const standing = a.allowedScopes.filter((s) => s !== "once" && !(learned && s === "always"));

  return (
    <div
      ref={ref}
      tabIndex={0}
      data-approval={a.id}
      aria-label={`${a.askingLabel} wants to run ${a.tool}`}
      onKeyDown={(e) => {
        // ⌘⏎ approves once, Esc denies. A plain Enter never approves.
        const k = approvalKey(e);
        if (!k) return;
        e.preventDefault();
        void (k === "approve" ? go("approve", "once") : go("deny"));
      }}
      className="flex min-w-0 flex-col gap-3 rounded-lg border-[1.5px] border-waiting bg-bg p-4 outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-focus"
    >
      <div className="flex items-center gap-2">
        <Avatar name={a.askingLabel} avatar={agent?.avatar} />
        <p className="text-base font-medium text-text">
          {a.askingLabel} wants to run <span className="font-mono">{a.tool}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base">
        <EffectTag effect={a.effect} />
        <span className="text-text">{a.summary}</span>
      </div>
      <p className="text-sm text-muted">
        <span className="text-subtle">Why: </span>
        {a.reason}
      </p>
      {(a.account || a.host) && (
        <p className="font-mono text-xs text-subtle">
          {[a.account, a.host].filter(Boolean).join(" · ")}
        </p>
      )}
      <InputBlock input={a.input} />
      {a.taintNote && (
        <p className="flex items-start gap-1.5 text-sm text-muted">
          <ShieldAlert size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" />
          {a.taintNote}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" loading={busy} onClick={() => void go("approve", "once")} title={SCOPE_NOTE.once}>
          Allow once
          <span className="font-mono text-xs opacity-70 touch:hidden">⌘⏎</span>
        </Button>
        {learned && (
          <Button variant="secondary" disabled={busy} onClick={() => void go("approve", "always")} title={LEARNED_NOTE}>
            Always allow this
          </Button>
        )}
        {standing.length > 0 && (
          <Menu
            align="start"
            items={standing.map((s) => ({ label: SCOPE_WORD[s], onSelect: () => void go("approve", s) }))}
            trigger={({ toggle, ref }) => (
              <button ref={ref} type="button" className="btn btn-secondary" onClick={toggle} disabled={busy}>
                More
                <ChevronDown size={14} strokeWidth={1.75} />
              </button>
            )}
          />
        )}
        <Button variant="secondary" disabled={busy} onClick={() => void go("deny")}>
          Deny
          <span className="font-mono text-xs text-subtle touch:hidden">Esc</span>
        </Button>
      </div>
      {learned && <p className="text-xs text-subtle">You've allowed this 3 times lately. {LEARNED_NOTE}</p>}
      {standing.length > 0 && (
        <p className="text-xs text-subtle">
          {standing.map((s) => `${SCOPE_WORD[s].replace("Allow ", "").replace("Always allow this", "Always")}: ${SCOPE_NOTE[s]}`).join(" ")}
        </p>
      )}
    </div>
  );
}

/** Identical answered approvals in a row: "tool · summary ×8 approved". */
export function RepeatedApprovals({ approvals }: { approvals: Approval[] }) {
  const a = approvals[0]!;
  const word = a.status === "approved" ? "approved" : a.status === "denied" ? "denied" : a.status;
  return (
    <div className="flex h-row items-center gap-2 rounded-lg border border-subtle px-3 text-sm text-muted">
      {a.status === "approved" ? <Check size={14} strokeWidth={1.75} className="text-accent-text" /> : <X size={14} strokeWidth={1.75} />}
      <span className="font-mono">{a.tool}</span>
      <span className="text-subtle">·</span>
      <span className="min-w-0 truncate">{a.summary}</span>
      <span className="shrink-0 text-subtle">
        ×{approvals.length} {word}
      </span>
    </div>
  );
}

/** Several waiting read-only requests from one run: one card with Allow all / Deny all. */
export function BulkApprovals({ approvals }: { approvals: Approval[] }) {
  const a = approvals[0]!;
  const agent = useApp((s) => s.agents[a.askingAgentId]);
  const [busy, setBusy] = useState(false);
  const all = async (d: "approve" | "deny") => {
    setBusy(true);
    for (const x of approvals) await answer(x, d, d === "approve" ? "once" : undefined);
    setBusy(false);
  };
  return (
    <div
      tabIndex={0}
      onKeyDown={(e) => {
        const k = approvalKey(e);
        if (k) void all(k);
      }}
      className="flex min-w-0 flex-col gap-3 rounded-lg border-[1.5px] border-waiting bg-bg p-4 outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-focus"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Avatar name={a.askingLabel} avatar={agent?.avatar} />
        <p className="font-medium text-text">
          {a.askingLabel} wants to read {approvals.length} things
        </p>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="primary" loading={busy} onClick={() => void all("approve")}>
            Allow all
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void all("deny")}>
            Deny all
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted">
        <span className="text-subtle">Why: </span>
        {a.reason}
      </p>
      <ul className="divide-y divide-[var(--border-subtle)] rounded-md border border-subtle">
        {approvals.map((x) => (
          <li key={x.id} className="flex h-row items-center gap-2 px-3 text-sm">
            <EffectTag effect={x.effect} />
            <span className="font-mono text-text">{x.tool}</span>
            <span className="min-w-0 flex-1 truncate text-muted">{x.summary}</span>
            <button type="button" className="text-xs text-subtle hover:text-text" onClick={() => void answer(x, "approve", "once")}>
              Allow
            </button>
            <button type="button" className="text-xs text-subtle hover:text-text" onClick={() => void answer(x, "deny")}>
              Deny
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SecretRequestCard({ request: r }: { request: SecretRequest }) {
  const agent = useApp((s) => s.agents[r.agentId]);
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => setValue(""), []);
  const name = agent?.name ?? "The agent";

  if (r.status !== "pending") {
    return (
      <div className="flex h-row items-center gap-2 rounded-lg border border-subtle px-3 text-sm text-muted">
        {r.status === "set" ? <Check size={14} strokeWidth={1.75} className="text-accent-text" /> : <X size={14} strokeWidth={1.75} />}
        {r.status === "set" ? (
          <span>
            <span className="font-mono">{r.name}</span> {r.replace ? "replaced" : "saved"}
          </span>
        ) : r.status === "skipped" ? (
          <span>
            Skipped <span className="font-mono">{r.name}</span>
          </span>
        ) : (
          <span>
            Request for <span className="font-mono">{r.name}</span> timed out
          </span>
        )}
      </div>
    );
  }

  const submit = async (skip = false) => {
    setBusy(true);
    try {
      const res = await api.answerSecret({ params: { id: r.id }, body: skip ? { skip: true } : { value } });
      setValue("");
      useApp.setState((s) => {
        const t = s.timelines[res.channelId];
        if (!t) return s;
        return { timelines: { ...s.timelines, [res.channelId]: { ...t, secretRequests: t.secretRequests.map((x) => (x.id === res.id ? res : x)) } } };
      });
    } catch {
      toast({ kind: "error", text: "Couldn't save the secret. Try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border-[1.5px] border-waiting bg-bg p-4 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-2">
        <KeyRound size={16} strokeWidth={1.5} className="text-muted" />
        <p className="font-medium text-text">
          {name} needs {r.replace ? "a new " : ""}<span className="font-mono">{r.name}</span>
        </p>
      </div>
      <div className="text-sm">
        <span className="text-subtle">{name} says: </span>
        <q className="text-muted">{r.reason}</q>
      </div>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (value) void submit();
        }}
      >
        <div className="flex items-center rounded-md border border-strong bg-bg focus-within:border-focus focus-within:ring-1 focus-within:ring-focus">
          <input
            ref={input}
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            aria-label={r.name}
            placeholder={`Paste ${r.name}`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-control min-w-0 flex-1 bg-transparent px-[10px] font-mono text-sm text-text outline-none placeholder:font-sans placeholder:text-subtle touch:h-[44px] touch:text-md"
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={async () => {
              // The clipboard is read only on this click (spec §6.9).
              try {
                setValue(await navigator.clipboard.readText());
              } catch {
                input.current?.focus();
              }
            }}
          >
            <Clipboard size={14} strokeWidth={1.75} /> Paste
          </button>
          <button type="button" className="btn btn-ghost btn-sm mr-0.5" onClick={() => setShow(!show)} aria-pressed={show}>
            {show ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
            {show ? "Hide" : "Show"}
          </button>
        </div>
        <p className="text-xs text-subtle">
          {r.replace ? "Replaces the saved value. Skip keeps the old one. " : ""}Stored on the server. Never shown again, and never sent to the model.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={!value} loading={busy}>
            Save
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void submit(true)}>
            Not now
          </Button>
        </div>
      </form>
    </div>
  );
}

