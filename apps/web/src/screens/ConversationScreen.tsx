// Home, DMs and topic channels share one stream (§8, §9).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Paperclip } from "lucide-react";
import type { Approval, Channel, Post, WorkCard as WorkCardT } from "@innbot/shared";
import { dropPending, loadOlder, loadTasks, loadTimeline, sendMessage, useApp, type LivePhase, type PendingSend, type Streaming, type Timeline } from "../store/app";
import { api } from "../lib/api";
import { addFiles } from "../lib/files";
import { dayBreaks, dur, since } from "../lib/format";
import { useNow } from "../lib/useNow";
import { openChannel, useUI } from "../store/ui";
import { ChannelHeader } from "../components/ChannelHeader";
import { Composer } from "../components/Composer";
import { OutboxStrip } from "../components/Outbox";
import { ModelSetup } from "../components/ModelSetup";
import { RoutineCard } from "../components/RoutineRow";
import { StreamScroller } from "../components/stream/Stream";
import { AgentMessage, QuietNote, SessionDivider, StreamingMessage, UserMessage } from "../components/stream/Message";
import { WorkCard } from "../components/stream/WorkCard";
import { ApprovalCard, BulkApprovals, RepeatedApprovals, SecretRequestCard, answerApproval } from "../components/stream/ApprovalCard";
import { ConnectorCard, DelegationPointer, DocCard, FanoutCard, PointerCard, SuggestionCard, AgentMessageCard, AgentsMessagedLine, SignInLinkCard, SkillOfferCard, PageLinkCard, ConnectionOfferCard, RoutineOfferCard, TopicShiftLine, RoutineFixCard } from "../components/stream/Cards";
import { Avatar, Button, Dot, Spinner } from "../components/ui";
import { FileChipRow, type FileAttachment } from "../components/FileChips";

type Item =
  | { k: "post"; post: Post }
  | { k: "card"; card: WorkCardT }
  | { k: "repeat"; approvals: Approval[]; key: string }
  | { k: "bulk"; approvals: Approval[]; key: string }
  | { k: "pending"; p: PendingSend }
  | { k: "stream"; s: Streaming; agentId: string | null };

function approvalOf(p: Post, t: Timeline): Approval | undefined {
  const at = p.attachments.find((a) => a.type === "approval");
  return at && at.type === "approval" ? t.approvals.find((a) => a.id === at.approvalId) : undefined;
}

function buildItems(t: Timeline, topic: boolean): Item[] {
  const posts = [...t.posts].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const ids = new Set(posts.map((p) => p.id));
  const anchored = new Map<string, WorkCardT[]>();
  const loose: WorkCardT[] = [];
  if (!topic) {
    for (const c of t.workCards) {
      if (!c.calls.length) continue;
      if (c.afterPostId && ids.has(c.afterPostId)) anchored.set(c.afterPostId, [...(anchored.get(c.afterPostId) ?? []), c]);
      else if (!c.afterPostId) loose.push(c);
    }
  }
  const out: Item[] = [];
  loose.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  let li = 0;
  for (const p of posts) {
    while (li < loose.length && loose[li]!.startedAt <= p.createdAt) out.push({ k: "card", card: loose[li++]! });
    out.push({ k: "post", post: p });
    for (const c of (anchored.get(p.id) ?? []).sort((a, b) => a.startedAt.localeCompare(b.startedAt))) out.push({ k: "card", card: c });
  }
  while (li < loose.length) out.push({ k: "card", card: loose[li++]! });

  // Collapse identical answered approvals and group pending read-only requests from one run.
  const res: Item[] = [];
  for (let i = 0; i < out.length; i++) {
    const it = out[i]!;
    const a = it.k === "post" ? approvalOf(it.post, t) : undefined;
    if (!a) {
      res.push(it);
      continue;
    }
    const group: Approval[] = [a];
    let j = i + 1;
    while (j < out.length) {
      const n = out[j]!;
      const b = n.k === "post" ? approvalOf(n.post, t) : undefined;
      if (!b) break;
      const same =
        a.status !== "pending"
          ? b.status === a.status && b.tool === a.tool && b.summary === a.summary
          : b.status === "pending" && a.effect === "read" && b.effect === "read" && b.runId === a.runId;
      if (!same) break;
      group.push(b);
      j++;
    }
    if (group.length > 1) {
      res.push(a.status === "pending" ? { k: "bulk", approvals: group, key: a.id } : { k: "repeat", approvals: group, key: a.id });
      i = j - 1;
    } else res.push(it);
  }
  return res;
}

function phaseWords(p: LivePhase): ReactNode {
  switch (p.phase) {
    case "thinking":
      return "Thinking";
    case "writing":
      return "Writing";
    case "tool": {
      const m = /^Running (\S+)/.exec(p.detail ?? "");
      return m ? (
        <>
          Running <span className="font-mono">{m[1]}</span>
        </>
      ) : (
        "Running a tool"
      );
    }
    case "waiting_agents":
      return p.detail ?? "Waiting on agents";
    default:
      return p.detail ?? "Working";
  }
}

function ActivityLines({ phases, topic }: { phases: LivePhase[]; topic: boolean }) {
  const agents = useApp((s) => s.agents);
  const now = useNow(phases.length > 0);
  if (!phases.length) return <div className="h-5" aria-hidden />;
  return (
    <div className="flex flex-col gap-1" aria-live="polite">
      {phases.map((p) => (
        <p key={p.runId} className="flex h-5 items-center gap-2 text-sm text-muted">
          <Dot status="working" />
          {/* "Choosing who replies…" belongs to no agent yet (server: ROUTING_PHASE_PREFIX). */}
          {topic && !p.runId.startsWith("routing_") && (
            <>
              <span className="text-text">{agents[p.agentId]?.name ?? "Agent"}</span>
              <span className="text-subtle">·</span>
            </>
          )}
          <span>{phaseWords(p)}</span>
          {!topic && <span className="text-subtle">· {dur(since(p.startedAt, now))}</span>}
        </p>
      ))}
    </div>
  );
}

function PostView({ post, t, topic, channel }: { post: Post; t: Timeline; topic: boolean; channel: Channel }) {
  const files = post.attachments.filter((a): a is FileAttachment => a.type === "file");
  const attachments = post.attachments.filter((a) => a.type !== "file").map((at, i) => {
    switch (at.type) {
      case "approval": {
        const a = t.approvals.find((x) => x.id === at.approvalId);
        return a ? <ApprovalCard key={i} approval={a} /> : null;
      }
      case "secret_request": {
        const r = t.secretRequests.find((x) => x.id === at.secretRequestId);
        return r ? <SecretRequestCard key={i} request={r} /> : null;
      }
      case "routine_card":
        return <RoutineCard key={i} routineId={at.routineId} />;
      case "fanout":
        return <FanoutCard key={i} batchId={at.batchId} channelId={channel.id} />;
      case "delegation_pointer":
        return <DelegationPointer key={i} batchId={at.batchId} channelId={channel.id} fromAgentId={post.authorAgentId} />;
      case "channel_suggestion":
        return <SuggestionCard key={i} suggestionId={at.suggestionId} />;
      case "connector_card":
        return <ConnectorCard key={i} packageId={at.packageId} />;
      case "pointer":
        return <PointerCard key={i} channelId={at.channelId} label={at.label} />;
      case "doc_card":
        return <DocCard key={i} slug={at.slug} text={post.kind === "system" ? post.text : `${at.title}${at.section ? ` · ${at.section}` : ""}`} unverified={post.tainted} />;
      case "agents_messaged":
        return <AgentsMessagedLine key={i} agentIds={at.agentIds} wantReply={at.wantReply} woken={at.woken} />;
      case "agent_message":
        return <AgentMessageCard key={i} fromAgentId={at.fromAgentId} channelId={at.channelId} preview={at.preview} untrusted={post.tainted} />;
      case "skill_offer":
        return <SkillOfferCard key={i} runId={at.runId} />;
      case "page_link":
        return <PageLinkCard key={i} page={at.page} label={at.label} />;
      case "routine_offer":
        return <RoutineOfferCard key={i} offerId={at.offerId} />;
      case "topic_shift":
        return <TopicShiftLine key={i} offerId={at.offerId} />;
      case "routine_fix":
        return <RoutineFixCard key={i} fixId={at.fixId} />;
      case "sign_in_link":
        return <SignInLinkCard key={i} url={at.url} label={at.label} connector={at.connector} expiresAt={at.expiresAt} />;
      case "connection_offer":
        return <ConnectionOfferCard key={i} offerId={at.offerId} />;
    }
  });

  switch (post.kind) {
    case "user":
      return <UserMessage post={post} />;
    case "agent":
    case "routine":
    case "subagent":
      return (
        <AgentMessage post={post} topic={topic}>
          <FileChipRow files={files} />
          {attachments.length > 0 && <div className="mt-3 flex flex-col gap-3">{attachments}</div>}
        </AgentMessage>
      );
    case "session_divider":
      return <SessionDivider post={post} />;
    case "system":
    case "moved_marker":
      // A doc update is its own quiet line: the card carries the note's text.
      if (post.attachments.length === 1 && (post.attachments[0]!.type === "doc_card" || post.attachments[0]!.type === "routine_fix" || post.attachments[0]!.type === "routine_offer" || post.attachments[0]!.type === "topic_shift" || post.attachments[0]!.type === "skill_offer" || post.attachments[0]!.type === "agent_message" || post.attachments[0]!.type === "agents_messaged" || post.attachments[0]!.type === "sign_in_link" || post.attachments[0]!.type === "page_link" || post.attachments[0]!.type === "connection_offer")) return <>{attachments}</>;
      return attachments.length ? (
        <div className="flex flex-col gap-2">
          {post.text && <QuietNote>{post.text}</QuietNote>}
          {attachments}
        </div>
      ) : (
        <QuietNote>{post.text}</QuietNote>
      );
    case "needs_you":
      return <div className="flex flex-col gap-3">{attachments.length ? attachments : <QuietNote>{post.text}</QuietNote>}</div>;
  }
}

/** Home: approvals and requests waiting elsewhere, with Go to / Approve once / Deny (§10.1). */
function ElsewhereStrip({ homeId }: { homeId: string }) {
  const tasks = useApp((s) => s.tasks);
  const channels = useApp((s) => s.channels);
  const agents = useApp((s) => s.agents);
  useEffect(() => {
    void loadTasks().catch(() => undefined);
  }, []);
  const items = (tasks ?? []).filter((x) => x.group === "needs_you" && x.channelId && x.channelId !== homeId);
  if (!items.length) return null;
  return (
    <div className="mb-2 flex flex-col gap-2">
      <p className="text-xs text-subtle">Waiting for you elsewhere</p>
      {items.map((it) => {
        const ch = channels[it.channelId!];
        const a = it.agentId ? agents[it.agentId] : undefined;
        return (
          <div key={it.id} className="flex flex-wrap items-center gap-2 rounded-lg border-[1.5px] border-waiting px-3 py-2 text-sm">
            {a && <Avatar name={a.name} avatar={a.avatar} />}
            <span className="min-w-0 flex-1 truncate text-text">{it.title}</span>
            <span className="text-subtle">{ch?.kind === "topic" ? `#${ch.slug}` : ch?.title}</span>
            <Button size="sm" variant="ghost" onClick={() => openChannel(it.channelId!)}>
              Go to
            </Button>
            {it.ref.type === "approval" && (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    await api.answerApproval({ params: { id: it.ref.id }, body: { decision: "approve", scope: "once" } });
                    void loadTasks();
                  }}
                >
                  Approve once
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await api.answerApproval({ params: { id: it.ref.id }, body: { decision: "deny" } });
                    void loadTasks();
                  }}
                >
                  Deny
                </Button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ConversationScreen({ channelId }: { channelId: string }) {
  const channel = useApp((s) => s.channels[channelId]);
  const t = useApp((s) => s.timelines[channelId]);
  const boot = useApp((s) => s.boot);
  const agents = useApp((s) => s.agents);
  const allPhases = useApp((s) => s.phases);
  const allStreams = useApp((s) => s.streams);
  const allPending = useApp((s) => s.pending);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const wide = document.documentElement.clientWidth >= 1180;

  // Where you left off, taken when you open the conversation (before it's marked read), so the
  // "New since you left" line stays put while you're here.
  const readMark = useRef<{ channelId: string; postId: string | null } | null>(null);
  if (readMark.current?.channelId !== channelId) {
    readMark.current = { channelId, postId: channel?.unread ? (channel.lastReadPostId ?? "") : null };
  }

  useEffect(() => {
    useApp.setState({ viewingChannelId: channelId });
    useUI.setState({ panel: { kind: "info" }, infoOverlay: false });
    setError(null);
    setDragging(false);
    dragDepth.current = 0;
    loadTimeline(channelId).catch(() => setError("Couldn't load this conversation."));
    void api.markRead({ params: { id: channelId } }).catch(() => undefined);
    return () => useApp.setState({ viewingChannelId: null });
  }, [channelId]);

  // Mark read when new posts arrive while looking.
  const postCount = t?.posts.length ?? 0;
  useEffect(() => {
    if (postCount && channel?.unread && document.hasFocus()) void api.markRead({ params: { id: channelId } }).catch(() => undefined);
  }, [postCount, channel?.unread, channelId]);

  const topic = channel?.kind === "topic";
  // The first post since you were last here that isn't your own.
  const firstUnreadId = useMemo(() => {
    const mark = readMark.current?.postId;
    if (mark == null || !t) return null;
    const p = t.posts.find((x) => x.id > mark && x.kind !== "user" && x.kind !== "session_divider");
    return p?.id ?? null;
  }, [t, channelId]);
  const phases = useMemo(() => Object.values(allPhases).filter((p) => p.channelId === channelId), [allPhases, channelId]);
  const streams = useMemo(() => Object.values(allStreams).filter((s) => s.channelId === channelId), [allStreams, channelId]);
  const pending = allPending.filter((p) => p.channelId === channelId);

  const items = useMemo(() => {
    if (!t) return [];
    const base = buildItems(t, topic);
    for (const p of pending) base.push({ k: "pending", p });
    for (const s of streams) {
      const run = t.activeRuns.find((r) => r.id === s.runId);
      const ph = Object.values(allPhases).find((p) => p.runId === s.runId);
      // Reasoning alone shows only while the run is thinking; reply text always shows.
      if (!s.text && !(s.reasoning && ph?.phase === "thinking")) continue;
      base.push({ k: "stream", s, agentId: run?.agentId ?? ph?.agentId ?? channel?.agentId ?? null });
    }
    return base;
  }, [t, topic, pending, streams, allPhases, channel?.agentId]);
  const breaks = useMemo(() => dayBreaks(items.map(itemAt)), [items]);

  // ⌘⏎ approves the waiting request when focus isn't in a text field (Esc is card-local).
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.key === "Enter" && (e.metaKey || e.ctrlKey))) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT") ) return;
      if (el?.closest("[data-approval]")) return; // the card handles it
      const pendingA = (t?.approvals ?? []).filter((a) => a.status === "pending");
      if (pendingA.length === 1) {
        e.preventDefault();
        void answerApproval(pendingA[0]!, "approve", "once");
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [t?.approvals]);

  if (!channel) {
    return <div className="flex h-full items-center justify-center text-muted">This conversation no longer exists.</div>;
  }

  const owner = agents[channel.agentId ?? channel.leadAgentId ?? ""];
  const activeRunIds = (t?.activeRuns ?? []).filter((r) => r.parentRunId == null).map((r) => r.id);
  const working = activeRunIds.length > 0 || phases.length > 0;
  const empty = t && t.posts.length === 0 && pending.length === 0;

  // Drag files anywhere over the conversation: "Drop to attach".
  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes("Files");
  const drop = {
    onDragEnter: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      addFiles(channelId, [...e.dataTransfer.files]);
    },
  };

  return (
    <div className="relative flex h-full flex-col" {...drop}>
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-dropdown flex items-center justify-center rounded-xl border-2 border-dashed border-focus bg-overlay fade-in" aria-hidden>
          <div className="flex items-center gap-2 rounded-lg bg-surface-2 px-4 py-3 text-md text-text">
            <Paperclip size={18} strokeWidth={1.5} />
            Drop to attach
          </div>
        </div>
      )}
      <ChannelHeader channel={channel} wide={wide} />
      {!t ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-muted">
          {error ?? (
            <>
              <Spinner /> Loading…
            </>
          )}
        </div>
      ) : (
        <StreamScroller
          channelKey={channelId}
          startAt={firstUnreadId ? "new-since-you-left" : null}
          itemCount={items.length}
          onNearTop={t.hasMore ? () => loadOlder(channelId) : undefined}
          footer={
            <div className="mt-4">
              <ActivityLines phases={phases} topic={topic} />
            </div>
          }
        >
          {t.hasMore && <p className="text-center text-xs text-subtle">Scroll up for earlier messages</p>}
          {empty && (
            <div className="py-16 text-center">
              {owner && <Avatar name={owner.name} avatar={owner.avatar} size={40} className="mb-4" />}
              <p className="font-display text-xl text-text">{topic ? `What should #${channel.slug} work on?` : `What should ${owner?.name ?? "it"} do?`}</p>
              <p className="mx-auto mt-2 max-w-[440px] text-base text-muted">
                {topic
                  ? "Members answer here. The lead replies when nobody is mentioned."
                  : `${owner?.name ?? "It"} has its own chat, tools and memory. Work keeps going if you close the window.`}
              </p>
            </div>
          )}
          {!boot?.modelReady && (
            <div>
              <ModelSetup />
            </div>
          )}
          {items.map((it, i) => {
            const day = breaks[i] ? <DayDivider label={breaks[i]!} /> : null;
            switch (it.k) {
              case "post":
                return (
                  <div key={it.post.id}>
                    {day}
                    {it.post.id === firstUnreadId && <NewSinceDivider />}
                    <PostView post={it.post} t={t} topic={topic} channel={channel} />
                  </div>
                );
              case "card":
                return (
                  <div key={it.card.id}>
                    {day}
                    <WorkCard
                      card={it.card}
                      running={t.activeRuns.some((r) => r.id === it.card.runId)}
                      waiting={t.activeRuns.some((r) => r.id === it.card.runId && r.status === "waiting_approval")}
                    />
                  </div>
                );
              case "repeat":
                return (
                  <div key={it.key}>
                    {day}
                    <RepeatedApprovals approvals={it.approvals} />
                  </div>
                );
              case "bulk":
                return (
                  <div key={it.key}>
                    {day}
                    <BulkApprovals approvals={it.approvals} />
                  </div>
                );
              case "pending":
                return (
                  <div key={it.p.clientId}>
                    {day}
                    <UserMessage
                      post={{ text: it.p.text, createdAt: it.p.at }}
                      files={it.p.files}
                      sending={it.p.status === "sending"}
                      failed={it.p.status === "failed"}
                      onRetry={() => void sendMessage(channelId, it.p.text, it.p.clientId, it.p.files).catch(() => undefined)}
                      onEdit={() => {
                        setDraft(it.p.text);
                        dropPending(it.p.clientId);
                      }}
                    />
                  </div>
                );
              case "stream":
                return (
                  <div key={`s-${it.s.runId}`}>
                    {day}
                    <StreamingMessage agentId={it.agentId} text={it.s.text} reasoning={it.s.reasoning} topic={topic} />
                  </div>
                );
            }
          })}
        </StreamScroller>
      )}
      <div className="mx-auto w-full max-w-[calc(var(--transcript-max)+48px)] shrink-0 px-6 pb-4 max-md:px-3 max-md:pb-[max(4px,env(safe-area-inset-bottom))]">
        <div className="max-h-[38vh] overflow-y-auto max-md:max-h-[30dvh]">
          {channel.kind === "home" && boot && <ElsewhereStrip homeId={boot.homeChannelId} />}
          {t && <OutboxStrip items={t.outbox} waits={t.waits} channelId={channelId} />}
        </div>
        <Composer
          channel={channel}
          working={working}
          activeRunIds={activeRunIds}
          workingNames={[...new Set((t?.activeRuns ?? []).filter((r) => r.parentRunId == null).map((r) => agents[r.agentId]?.name).filter((x): x is string => !!x))]}
          draft={draft}
          onDraftTaken={() => setDraft(null)}
        />
      </div>
    </div>
  );
}

/** Where you left off: a quiet line above the first post since your last visit. */
/** When an item's time, for the day dividers: null for grouped approvals (they follow the day before). */
function itemAt(it: Item): string | null {
  switch (it.k) {
    case "post":
      return it.post.createdAt;
    case "card":
      return it.card.startedAt;
    case "pending":
      return it.p.at;
    case "stream":
      return new Date().toISOString();
    default:
      return null;
  }
}

/** "Today", "Yesterday" or "Monday, Dec 7", above the first message of each day. */
function DayDivider({ label }: { label: string }) {
  return (
    <div className="mb-4 flex items-center gap-3" role="separator" aria-label={label}>
      <div className="flex-1 border-t border-subtle" />
      <span className="text-xs font-medium text-subtle">{label}</span>
      <div className="flex-1 border-t border-subtle" />
    </div>
  );
}

function NewSinceDivider() {
  return (
    <div id="new-since-you-left" className="mb-4 flex items-center gap-3" role="separator" aria-label="New since you left">
      <div className="h-px flex-1 bg-accent" />
      <span className="text-xs font-medium text-accent-text">New since you left</span>
      <div className="h-px flex-1 bg-accent" />
    </div>
  );
}
