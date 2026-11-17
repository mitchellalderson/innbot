import { useEffect, useState } from "react";
import { BookOpen, Brain, ChevronRight, CornerDownRight, ExternalLink, FileText, GitFork, Hash, LogIn, Plug, Repeat, Shield, Wrench, X } from "lucide-react";
import { expiresIn } from "../../lib/format";
import type { ConnectionOffer, RoutineFix, RoutineOffer, SkillOffer, SubagentBatch, TopicShiftHint } from "@innbot/shared";
import { ApiError } from "../../lib/api";
import { RoutineCard } from "../RoutineRow";
import { callGap } from "../../lib/api";
import { api } from "../../lib/api";
import { useApp } from "../../store/app";
import { go, openChannel, openPanel } from "../../store/ui";
import type { ChannelSuggestion } from "../../contract-gaps";
import { Avatar, Button, Dot, cx } from "../ui";
import { toast } from "../Toasts";

type Child = SubagentBatch["children"][number];

function childStatus(c: Child) {
  switch (c.status) {
    case "done":
      return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="done" />Done</span>;
    case "failed":
      return <span className="inline-flex items-center gap-1.5 text-danger-text"><Dot status="failed" />Failed</span>;
    case "stopped":
      return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="idle" />Stopped</span>;
    case "queued":
      return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="queued" />Queued</span>;
    case "asking":
      return <span className="inline-flex items-center gap-1.5 text-waiting-text"><Dot status="needs_you" />Has a question</span>;
    case "waiting_approval":
      return <span className="text-waiting-text">Waiting for your approval</span>;
    default:
      return <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="working" />Working</span>;
  }
}

function ChildLine({ c }: { c: Child }) {
  const agent = useApp((s) => s.agents[c.agentId]);
  const waiting = c.status === "waiting_approval" || c.status === "asking";
  return (
    <button
      type="button"
      onClick={() => openPanel({ kind: "conversation", conversationId: c.conversationId })}
      className={cx("group relative flex min-h-[36px] w-full items-center touch:min-h-[44px] gap-2 border-t border-subtle px-3 py-1.5 text-left text-sm hover:bg-surface-1")}
    >
      {waiting && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-waiting" />}
      <Avatar name={agent?.name ?? c.label} avatar={agent?.avatar} />
      <span className="shrink-0 font-mono text-text">
        {agent?.slug ?? "agent"}/{c.label}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted">{c.status === "done" && c.report ? c.report : c.question}</span>
      <span className="shrink-0 text-xs">{childStatus(c)}</span>
      <ChevronRight size={14} strokeWidth={1.75} className="shrink-0 text-subtle opacity-0 group-hover:opacity-100" />
    </button>
  );
}

export function FanoutCard({ batchId, channelId }: { batchId: string; channelId: string }) {
  const batch = useApp((s) => s.timelines[channelId]?.batches.find((b) => b.id === batchId));
  if (!batch) return null;
  const done = batch.children.filter((c) => c.status === "done" || c.status === "failed" || c.status === "stopped").length;
  return (
    <div className="card overflow-hidden">
      <div className="flex h-row items-center gap-2 px-3 text-sm">
        <GitFork size={14} strokeWidth={1.75} className="text-muted" />
        <span className="text-text">Asked {batch.children.length} {batch.children.length === 1 ? "agent" : "agents"}</span>
        <span className="text-muted">· {done === batch.children.length ? "All done" : `${done} done`}</span>
      </div>
      {batch.children.map((c) => (
        <ChildLine key={c.runId} c={c} />
      ))}
    </div>
  );
}

/** In the delegate's DM: one pointer per delegated batch, updated in place. */
export function DelegationPointer({ batchId, channelId, fromAgentId }: { batchId: string; channelId: string; fromAgentId: string | null }) {
  const batch = useApp((s) => s.timelines[channelId]?.batches.find((b) => b.id === batchId));
  const ownerId = useApp((s) => s.channels[channelId]?.agentId);
  const from = useApp((s) => (fromAgentId ? s.agents[fromAgentId] : undefined));
  if (!batch) return null;
  const mine = batch.children.filter((c) => c.agentId === ownerId);
  return (
    <div className="card overflow-hidden">
      <div className="flex h-row items-center gap-2 px-3 text-sm">
        <CornerDownRight size={14} strokeWidth={1.75} className="text-muted" />
        <span className="text-text">{from?.name ?? "Another agent"} handed over work</span>
      </div>
      {(mine.length ? mine : batch.children).map((c) => (
        <ChildLine key={c.runId} c={c} />
      ))}
    </div>
  );
}

export function SuggestionCard({ suggestionId }: { suggestionId: string }) {
  const [s, setS] = useState<ChannelSuggestion | null>(null);
  const [missing, setMissing] = useState(false);
  const [move, setMove] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    callGap("getSuggestion", { params: { id: suggestionId } })
      .then((x) => {
        setS(x);
        setMove(x.movable.map((m) => m.id));
      })
      .catch(() => setMissing(true));
  }, [suggestionId]);
  if (missing || !s) return null;
  if (s.status !== "pending") {
    return <p className="text-center text-xs text-subtle">{s.status === "accepted" ? `Created #${s.slug}` : `Not now: #${s.slug}`}</p>;
  }
  const answer = async (accept: boolean) => {
    setBusy(true);
    try {
      const res = await api.answerSuggestion({ params: { id: s.id }, body: { accept, move: accept ? move : [] } });
      setS({ ...s, status: accept ? "accepted" : "dismissed" });
      if (res.channel) openChannel(res.channel.id);
    } catch {
      toast({ kind: "error", text: "Couldn't answer the suggestion." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 rounded-lg border-[1.5px] border-waiting bg-bg p-4">
      <div className="flex items-center gap-2">
        <Hash size={16} strokeWidth={1.5} className="text-muted" />
        <p className="font-medium text-text">Create #{s.slug}?</p>
      </div>
      <p className="text-sm text-muted">{s.reason}</p>
      {s.movable.length > 0 && (
        <div>
          <p className="mb-1 text-sm text-text">Move these into it</p>
          {s.movable.map((m) => (
            <label key={m.id} className="flex h-[28px] cursor-pointer items-center gap-2 text-sm text-muted touch:h-[44px]">
              <input
                type="checkbox"
                className="accent-[var(--accent)]"
                checked={move.includes(m.id)}
                onChange={() => setMove(move.includes(m.id) ? move.filter((x) => x !== m.id) : [...move, m.id])}
              />
              {m.label}
            </label>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" loading={busy} onClick={() => void answer(true)}>
          Create #{s.slug}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void answer(false)}>
          Not now
        </Button>
      </div>
    </div>
  );
}

export function PointerCard({ channelId, label }: { channelId: string; label: string }) {
  const ch = useApp((s) => s.channels[channelId]);
  return (
    <button type="button" onClick={() => openChannel(channelId)} className="card flex h-row items-center gap-2 px-3 text-left text-sm hover:bg-surface-1 touch:h-[44px]">
      <CornerDownRight size={14} strokeWidth={1.75} className="text-muted" />
      <span className="text-muted">From {ch?.kind === "topic" ? `#${ch.slug}` : (ch?.title ?? "elsewhere")}:</span>
      <span className="min-w-0 truncate text-text">{label}</span>
    </button>
  );
}

/**
 * One quiet line when an agent briefed several agents: "Messaged [avatars] 4 agents". Each briefing
 * landed in that agent's own chat; an avatar opens it.
 */
export function AgentsMessagedLine({ agentIds, wantReply, woken }: { agentIds: string[]; wantReply: boolean; woken?: boolean }) {
  const agents = useApp((s) => s.agents);
  const list = agentIds.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a);
  const names = list.map((a) => a.name).join(", ");
  return (
    <div className="flex items-center justify-end gap-2 text-sm text-subtle" aria-label={`Messaged ${names}`}>
      <span>Messaged</span>
      <span className="flex -space-x-1">
        {list.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => openChannel(a.dmChannelId)}
            title={`${a.name}: open their chat`}
            className="rounded-full ring-2 ring-[var(--bg)] hover:z-10"
          >
            <Avatar name={a.name} avatar={a.avatar} size={18} />
          </button>
        ))}
      </span>
      <span title={names}>
        {list.length === 1 ? list[0]!.name : `${list.length} agents`}
        {wantReply ? " · replies will show here" : woken === false ? " · they'll see it next time they run" : ""}
      </span>
    </div>
  );
}

/**
 * An agent's answer that lives in its own DM, shown where it was asked: "Message from Analyst",
 * a short preview, and Open to read it in full in that agent's chat.
 */
export function AgentMessageCard({ fromAgentId, channelId, preview, untrusted }: { fromAgentId: string; channelId: string; preview: string; untrusted?: boolean }) {
  const a = useApp((s) => s.agents[fromAgentId]);
  return (
    <button
      type="button"
      onClick={() => openChannel(channelId)}
      className="card flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-surface-1"
      aria-label={`Message from ${a?.name ?? "an agent"}. Open their chat`}
    >
      <span className="flex items-center gap-2 text-sm">
        {a && <Avatar name={a.name} avatar={a.avatar} size={18} />}
        <span className="text-muted">Message from</span>
        <span className="font-medium text-text">{a?.name ?? "an agent"}</span>
        {untrusted && <Shield size={13} strokeWidth={1.75} className="text-subtle" aria-label="Written after reading untrusted content" />}
        <span className="ml-auto text-link">Open</span>
      </span>
      <span className="line-clamp-2 text-sm text-muted">{preview}</span>
    </button>
  );
}

export function ConnectorCard({ packageId }: { packageId: string }) {
  return (
    <button type="button" onClick={() => go({ page: "connectors", id: packageId })} className="card flex h-control items-center gap-2 px-3 text-left text-sm hover:bg-surface-1 touch:h-[44px]">
      <Plug size={14} strokeWidth={1.75} className="text-muted" />
      <span className="text-text">A connector is ready to review</span>
      <span className="ml-auto text-link">Review</span>
    </button>
  );
}

/**
 * A connector's sign-in link (Composio, or any connector that returns `sign_in`). The domain is shown
 * so the user can see where they're signing in; the host already checked it's the connector's own.
 */
export function SignInLinkCard({ url, label, connector, expiresAt }: { url: string; label: string; connector: string; expiresAt: string | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [expiresAt]);
  const expired = !!expiresAt && new Date(expiresAt).getTime() <= Date.now();
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  })();
  return (
    <div className="card mx-auto flex w-full max-w-[480px] items-center gap-3 px-3 py-3">
      <span className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-md bg-surface-1 text-muted">
        <LogIn size={16} strokeWidth={1.75} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-text">Sign in to {label}</div>
        {/* The domain and expiry always show; "via …" gives way first. */}
        <div className="flex min-w-0 gap-1 whitespace-nowrap text-xs text-muted">
          <span className="shrink-0 font-mono">{host}</span>
          {expiresAt && <span className={cx("shrink-0", expired && "text-danger-text")}>· {expired ? "Expired, ask for a new link" : expiresIn(expiresAt)}</span>}
          <span className="min-w-0 truncate">· via {connector}</span>
        </div>
      </div>
      {expired ? (
        <span className="shrink-0 text-sm text-subtle">Expired</span>
      ) : (
        <a href={url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm shrink-0">
          Open sign-in
          <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
        </a>
      )}
    </div>
  );
}

/** A living doc was updated: one quiet line that opens the doc. */
export function DocCard({ slug, text, unverified }: { slug: string; text: string; unverified: boolean }) {
  return (
    <button
      type="button"
      onClick={() => go({ page: "docs", id: slug })}
      className="card mx-auto flex h-control w-full max-w-[480px] items-center gap-2 px-3 text-left text-sm hover:bg-surface-1 touch:h-[44px]"
    >
      <FileText size={14} strokeWidth={1.75} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-text">{text}</span>
      {unverified && (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted">
          <Dot status="needs_you" />
          Unverified
        </span>
      )}
      <span className="shrink-0 text-link">Open</span>
    </button>
  );
}

/** A quiet line that opens a page, e.g. "Tidied memory: merged 4, flagged 1" → Memory. */
export function PageLinkCard({ page, label }: { page: "memory"; label: string }) {
  return (
    <button
      type="button"
      onClick={() => go({ page })}
      className="card mx-auto flex h-control w-full max-w-[480px] items-center gap-2 px-3 text-left text-sm hover:bg-surface-1 touch:h-[44px]"
    >
      <Brain size={14} strokeWidth={1.75} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-text">{label}</span>
      <span className="shrink-0 text-link">Review</span>
    </button>
  );
}

/** The host's one-time offer after a long, clean run (§3.5). Accepting writes a draft and opens it. */
export function SkillOfferCard({ runId }: { runId: string }) {
  const [offer, setOffer] = useState<SkillOffer | null>(null);
  const [busy, setBusy] = useState<"accept" | "dismiss" | null>(null);
  useEffect(() => {
    api.getSkillOffer({ params: { runId } }).then(setOffer, () => setOffer(null));
  }, [runId]);
  if (!offer) return null;
  if (offer.status === "dismissed") return <p className="text-center text-xs text-subtle">Not saved as a skill</p>;
  if (offer.status === "accepted" && offer.skillId) {
    return (
      <button type="button" onClick={() => go({ page: "skills", id: offer.skillId })} className="card mx-auto flex h-control w-full max-w-[480px] items-center gap-2 px-3 text-left text-sm hover:bg-surface-1 touch:h-[44px]">
        <BookOpen size={14} strokeWidth={1.75} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate text-text">Saved as a draft skill</span>
        <span className="shrink-0 text-link">Review</span>
      </button>
    );
  }
  const accept = async () => {
    setBusy("accept");
    try {
      const skill = await api.acceptSkillOffer({ params: { runId } });
      setOffer({ runId, status: "accepted", skillId: skill.id });
      go({ page: "skills", id: skill.id });
    } catch {
      toast({ kind: "error", text: "Couldn't save the skill." });
    } finally {
      setBusy(null);
    }
  };
  const dismiss = async () => {
    setBusy("dismiss");
    try {
      setOffer(await api.dismissSkillOffer({ params: { runId } }));
    } catch {
      toast({ kind: "error", text: "Couldn't dismiss it." });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="mx-auto flex w-full max-w-[480px] flex-col gap-2 rounded-lg border border-subtle bg-bg p-4">
      <div className="flex items-center gap-2">
        <BookOpen size={16} strokeWidth={1.5} className="text-muted" />
        <p className="font-medium text-text">Save this as a skill?</p>
      </div>
      <p className="text-sm text-muted">Agents could follow the same method next time. It's saved as a draft for you to review; nothing changes until you publish it.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" loading={busy === "accept"} disabled={busy !== null} onClick={() => void accept()}>Save as draft</Button>
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void dismiss()}>Not now</Button>
      </div>
    </div>
  );
}

const CHOSEN: Record<NonNullable<ConnectionOffer["choice"]>, string> = {
  composio: "a sign-in link is on its way",
  build: "building a connector",
  mcp: "adding an MCP server",
};

/** "Connect <app>?": an agent couldn't reach a service and offers a way in. Dismissible. */
export function ConnectionOfferCard({ offerId }: { offerId: string }) {
  const [offer, setOffer] = useState<ConnectionOffer | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const agent = useApp((s) => (offer ? s.agents[offer.agentId] : undefined));
  useEffect(() => {
    api.getConnectionOffer({ params: { id: offerId } }).then(setOffer, () => setOffer(null));
  }, [offerId]);
  if (!offer) return null;
  if (offer.status === "dismissed") return <p className="text-center text-xs text-subtle">Not connecting {offer.app}</p>;
  if (offer.status === "accepted" && offer.choice) {
    return (
      <p className="flex items-center justify-center gap-1.5 text-center text-xs text-subtle">
        <Plug size={12} strokeWidth={1.75} aria-hidden />
        Connecting {offer.app}: {CHOSEN[offer.choice]}
      </p>
    );
  }
  const answer = async (choice: "composio" | "mcp" | "build" | "dismiss") => {
    setBusy(choice);
    try {
      setOffer(await api.answerConnectionOffer({ params: { id: offerId }, body: { choice } }));
      if (choice === "mcp") go({ page: "mcp" });
    } catch {
      toast({ kind: "error", text: "Couldn't send your answer. Try again." });
    } finally {
      setBusy(null);
    }
  };
  const primary = offer.route === "composio" ? ("composio" as const) : ("build" as const);
  return (
    <div className="mx-auto flex w-full max-w-[480px] flex-col gap-2 rounded-lg border border-subtle bg-bg p-4">
      <div className="flex items-center gap-2">
        <Plug size={16} strokeWidth={1.5} className="text-muted" aria-hidden />
        <p className="font-medium text-text">Connect {offer.app}?</p>
      </div>
      <p className="text-sm text-muted">
        <span className="text-subtle">{agent?.name ?? "The agent"}: </span>
        {offer.reason}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" loading={busy === primary} disabled={busy !== null} onClick={() => void answer(primary)}>
          {primary === "composio" ? "Connect with Composio" : "Build a connector"}
        </Button>
        <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => void answer("mcp")}>Add an MCP server</Button>
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void answer("dismiss")}>Not now</Button>
      </div>
    </div>
  );
}

/** The host's offer to turn work the user keeps asking for into a routine. Nothing is created until accepted. */
export function RoutineOfferCard({ offerId }: { offerId: string }) {
  const [offer, setOffer] = useState<RoutineOffer | null>(null);
  const [busy, setBusy] = useState<"accept" | "dismiss" | null>(null);
  useEffect(() => {
    api.getRoutineOffer({ params: { id: offerId } }).then(setOffer, () => setOffer(null));
  }, [offerId]);
  if (!offer) return null;
  if (offer.status === "dismissed") return <p className="text-center text-xs text-subtle">Not made a routine</p>;
  if (offer.status === "accepted" && offer.routineId) return <RoutineCard routineId={offer.routineId} />;
  const act = async (kind: "accept" | "dismiss") => {
    setBusy(kind);
    try {
      setOffer(kind === "accept" ? await api.acceptRoutineOffer({ params: { id: offerId } }) : await api.dismissRoutineOffer({ params: { id: offerId } }));
    } catch (e) {
      toast({ kind: "error", text: e instanceof ApiError ? e.message : kind === "accept" ? "Couldn't create the routine." : "Couldn't dismiss it." });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="mx-auto flex w-full max-w-[480px] flex-col gap-2 rounded-lg border border-subtle bg-bg p-4">
      <div className="flex items-center gap-2">
        <Repeat size={16} strokeWidth={1.5} className="text-muted" />
        <p className="font-medium text-text">Make this a routine?</p>
      </div>
      <p className="text-sm text-muted">{offer.reason}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Name</dt>
        <dd className="min-w-0 truncate text-text">{offer.name}</dd>
        <dt className="text-muted">When</dt>
        <dd className="min-w-0 truncate text-text">{offer.scheduleText}</dd>
        <dt className="text-muted">Owner</dt>
        <dd className="min-w-0 truncate text-text">{offer.agentName}</dd>
        <dt className="text-muted">Does</dt>
        <dd className="line-clamp-3 min-w-0 text-text">{offer.prompt}</dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" loading={busy === "accept"} disabled={busy !== null} onClick={() => void act("accept")}>Create routine</Button>
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void act("dismiss")}>Not now</Button>
      </div>
    </div>
  );
}

/** A quiet hint when a message changes subject. Never switches by itself. */
export function TopicShiftLine({ offerId }: { offerId: string }) {
  const [hint, setHint] = useState<TopicShiftHint | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.getTopicShift({ params: { id: offerId } }).then(setHint, () => setHint(null));
  }, [offerId]);
  if (!hint || hint.status !== "offered") return null;
  const act = async (kind: "accept" | "dismiss") => {
    setBusy(true);
    try {
      setHint(kind === "accept" ? await api.acceptTopicShift({ params: { id: offerId } }) : await api.dismissTopicShift({ params: { id: offerId } }));
    } catch (e) {
      toast({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't start a new topic." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center justify-center gap-2 text-xs text-muted">
      <span>New topic? Start fresh to keep context lean</span>
      <button type="button" disabled={busy} onClick={() => void act("accept")} className="text-link hover:underline disabled:opacity-50">New topic</button>
      <button type="button" aria-label="Dismiss" disabled={busy} onClick={() => void act("dismiss")} className="text-subtle hover:text-text disabled:opacity-50">
        <X size={12} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** A fix an agent proposed for its routine (self-healing). Nothing changes until the user applies it. */
export function RoutineFixCard({ fixId }: { fixId: string }) {
  const [fix, setFix] = useState<RoutineFix | null>(null);
  const [busy, setBusy] = useState<"apply" | "dismiss" | null>(null);
  useEffect(() => {
    api.getRoutineFix({ params: { id: fixId } }).then(setFix, () => setFix(null));
  }, [fixId]);
  if (!fix || fix.status === "diagnosing") return null;
  if (fix.status === "applied") return <p className="text-center text-xs text-subtle">Fix applied to {fix.routineName}</p>;
  if (fix.status === "dismissed") return <p className="text-center text-xs text-subtle">Fix for {fix.routineName} dismissed</p>;
  const act = async (kind: "apply" | "dismiss") => {
    setBusy(kind);
    try {
      setFix(kind === "apply" ? await api.applyRoutineFix({ params: { id: fixId } }) : await api.dismissRoutineFix({ params: { id: fixId } }));
    } catch {
      toast({ kind: "error", text: kind === "apply" ? "Couldn't apply the fix." : "Couldn't dismiss it." });
    } finally {
      setBusy(null);
    }
  };
  const c = fix.changes;
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col gap-3 rounded-lg border border-subtle bg-bg p-4">
      <div className="flex items-center gap-2">
        <Wrench size={16} strokeWidth={1.5} className="text-muted" />
        <p className="font-medium text-text">Fix {fix.routineName}?</p>
      </div>
      <p className="text-sm text-muted">{fix.diagnosis}</p>
      <div className="flex flex-col gap-2 text-sm">
        {c.prompt && (
          <div>
            <p className="mb-1 text-xs text-subtle">New prompt</p>
            <p className="max-h-[160px] overflow-y-auto whitespace-pre-wrap rounded-md bg-surface-1 px-3 py-2 text-text">{c.prompt}</p>
          </div>
        )}
        {c.scheduleText && (
          <p className="text-text">
            <span className="text-subtle">New schedule: </span>
            {c.scheduleText}
          </p>
        )}
        {c.addConnectors && c.addConnectors.length > 0 && (
          <p className="text-text">
            <span className="text-subtle">Give it: </span>
            {c.addConnectors.map((x) => x.title).join(", ")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" loading={busy === "apply"} disabled={busy !== null} onClick={() => void act("apply")}>Apply fix</Button>
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void act("dismiss")}>Dismiss</Button>
      </div>
    </div>
  );
}
