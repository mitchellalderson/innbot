import { lazy, Suspense, useState } from "react";
import { clerkEnabled } from "../lib/auth";
import {
  Users,
  Activity,
  Archive,
  BookOpen,
  Boxes,
  Brain,
  ChevronRight,
  FileText,
  Hash,
  House,
  Menu as MenuIcon,
  ListChecks,
  Plug,
  Plus,
  Repeat,
  Server,
  Settings as SettingsIcon,
  SquarePen,
  X,
} from "lucide-react";
import { useApp } from "../store/app";
import { go, openChannel, setDrawer, useUI, type Route } from "../store/ui";
import { api } from "../lib/api";
import { usd } from "../lib/format";
import { Avatar, Dot, IconButton, STATUS_WORD, Tooltip, cx } from "./ui";
import { ConnectionMenu } from "./ConnectionMenu";
import { NewChannelDialog } from "./NewChannelDialog";

/** Clerk mode only: loaded on demand so a local install never fetches Clerk. */
const AccountFooter = lazy(() => import("./AccountFooter"));

/** Phones: opens the sidebar drawer. Sits at the start of each screen's top bar. */
export function MenuButton() {
  const waiting = useApp((s) => s.boot?.waitingTotal ?? 0);
  return (
    <span className="relative inline-flex">
      <IconButton label="Open menu" tip={false} aria-haspopup="dialog" onClick={() => setDrawer(true)}>
        <MenuIcon size={20} strokeWidth={1.5} />
      </IconButton>
      {waiting > 0 && <span aria-hidden className="pointer-events-none absolute right-2 top-2 h-2 w-2 rounded-full border-2 border-status-waiting" />}
    </span>
  );
}

export function Sidebar({ onNavigate, phone }: { onNavigate?: () => void; /** In the phone drawer: full width, safe areas, a close button. */ phone?: boolean }) {
  const boot = useApp((s) => s.boot);
  const agents = useApp((s) => s.agents);
  const order = useApp((s) => s.agentOrder);
  const channels = useApp((s) => s.channels);
  const route = useUI((s) => s.route);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [newChannel, setNewChannel] = useState(false);

  const currentChannelId = route.page === "channel" ? (route.id ?? boot?.homeChannelId ?? null) : null;
  const list = order.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a && !a.isDefault);
  const topics = Object.values(channels).filter((c) => c.kind === "topic" && !c.archived);
  const archived = Object.values(channels).filter((c) => c.kind === "topic" && c.archived);
  const features = new Set(boot?.features ?? []);
  const nav = (fn: () => void) => () => {
    fn();
    onNavigate?.();
  };

  const firstNeedsYou = list.find((a) => a.status === "needs_you");
  const fleet = boot?.fleet;

  const newTopic = async () => {
    const id = currentChannelId ?? boot?.homeChannelId;
    if (!id) return;
    openChannel(id);
    await api.newTopic({ params: { id } }).catch(() => undefined);
    onNavigate?.();
  };

  return (
    <nav aria-label="Sidebar" className={cx("flex h-full shrink-0 flex-col border-r border-subtle bg-surface-1", phone ? "w-full pb-safe pt-safe" : "w-sidebar")}>
      <div className="flex items-start px-4 pb-2 pt-4">
        <div>
          <div className="font-display text-lg leading-none">innbot</div>
          <div className="mt-2 flex h-[3px] w-12" aria-hidden>
            <i className="flex-1 bg-brand-salmon" />
            <i className="flex-1 bg-brand-blue" />
            <i className="flex-1 bg-brand-green" />
          </div>
        </div>
        {phone && (
          <IconButton label="Close menu" tip={false} className="-mr-2 -mt-3 ml-auto" onClick={() => setDrawer(false)}>
            <X size={20} strokeWidth={1.5} />
          </IconButton>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <button type="button" onClick={newTopic} className="btn btn-ghost mt-1 w-full justify-start px-2 text-text">
          <SquarePen size={16} strokeWidth={1.5} />
          New topic
          <span className="ml-auto font-mono text-xs text-subtle touch:hidden">⌘N</span>
        </button>

        <Row
          selected={!!boot && currentChannelId === boot.homeChannelId}
          onClick={nav(() => boot && openChannel(boot.homeChannelId))}
          icon={<House size={16} strokeWidth={1.5} className="text-muted" />}
          label="Home"
          waiting={boot?.waitingTotal ?? 0}
          unread={!!(boot && channels[boot.homeChannelId]?.unread)}
          working={!!(boot && channels[boot.homeChannelId]?.working)}
        />

        {fleet && (fleet.needsYou > 0 || fleet.working > 0) && (
          <p className="px-2 pb-1 pt-2 text-sm text-muted">
            {fleet.needsYou > 0 && (
              <button type="button" className="text-waiting-text hover:underline" onClick={nav(() => firstNeedsYou && openChannel(firstNeedsYou.dmChannelId))}>
                {fleet.needsYou} needs you
              </button>
            )}
            {fleet.needsYou > 0 && fleet.working > 0 && " · "}
            {fleet.working > 0 && `${fleet.working} working`}
          </p>
        )}

        <SectionTitle
          action={
            <IconButton label="New agent" onClick={() => useUI.setState({ agentSheet: { mode: "create" } })}>
              <Plus size={14} strokeWidth={1.75} />
            </IconButton>
          }
        >
          Agents
        </SectionTitle>
        {list.filter((a) => !a.archived).map((a) => (
          <Row
            key={a.id}
            selected={currentChannelId === a.dmChannelId}
            onClick={nav(() => openChannel(a.dmChannelId))}
            icon={
              <Tooltip text={STATUS_WORD[a.status]} side="right">
                <span aria-label={STATUS_WORD[a.status]} className="inline-flex">
                  <Avatar name={a.name} avatar={a.avatar} status={a.status} ring={currentChannelId === a.dmChannelId ? "var(--surface-1)" : "var(--surface-1)"} />
                </span>
              </Tooltip>
            }
            label={a.name}
            hint={a.team ? undefined : a.access === "use" ? `Shared by ${a.ownerName ?? "a teammate"}` : a.shared ? "Shared" : undefined}
            sub={a.status === "working" || a.status === "needs_you" ? STATUS_WORD[a.status] : undefined}
            waiting={a.waitingCount}
            unread={a.unread}
          />
        ))}
        {list.length === 0 && <p className="px-2 py-1 text-sm text-subtle">No agents yet</p>}

        <SectionTitle
          action={
            <IconButton label="New channel" onClick={() => setNewChannel(true)}>
              <Plus size={14} strokeWidth={1.75} />
            </IconButton>
          }
        >
          Channels
        </SectionTitle>
        {topics.map((c) => (
          <Row
            key={c.id}
            selected={currentChannelId === c.id}
            onClick={nav(() => openChannel(c.id))}
            icon={<Hash size={14} strokeWidth={1.75} className="text-subtle" />}
            label={c.slug ?? c.title}
            waiting={c.waitingCount}
            unread={c.unread}
            working={c.working}
          />
        ))}
        {archived.length > 0 && (
          <div>
            <button
              type="button"
              aria-expanded={archivedOpen}
              onClick={() => setArchivedOpen(!archivedOpen)}
              className="flex h-row w-full items-center gap-2 rounded-md px-2 text-sm text-subtle hover:bg-surface-2 hover:text-text touch:h-[44px]"
            >
              <ChevronRight size={14} strokeWidth={1.75} className={cx("transition-transform duration-base", archivedOpen && "rotate-90")} />
              Archived · {archived.length}
            </button>
            {archivedOpen &&
              archived.map((c) => (
                <div key={c.id} className="group flex h-row items-center gap-2 rounded-md px-2 pl-6 hover:bg-surface-2 touch:h-[44px]">
                  <Archive size={14} strokeWidth={1.75} className="text-subtle" />
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-subtle" onClick={nav(() => openChannel(c.id))}>
                    {c.slug}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm opacity-0 focus:opacity-100 group-hover:opacity-100 touch:opacity-100"
                    onClick={() => void api.updateChannel({ params: { id: c.id }, body: { archived: false } })}
                  >
                    Restore
                  </button>
                </div>
              ))}
          </div>
        )}

        <SectionTitle>Library</SectionTitle>
        <LibRow route={{ page: "tasks" }} icon={<ListChecks size={16} strokeWidth={1.5} />} label="Tasks" onNavigate={onNavigate} />
        <LibRow route={{ page: "routines" }} icon={<Repeat size={16} strokeWidth={1.5} />} label="Routines" onNavigate={onNavigate} />
        <LibRow route={{ page: "connectors", id: null }} icon={<Plug size={16} strokeWidth={1.5} />} label="Connections" onNavigate={onNavigate} />
        {features.has("docs") && <LibRow route={{ page: "docs", id: null }} icon={<FileText size={16} strokeWidth={1.5} />} label="Docs" onNavigate={onNavigate} />}
        {features.has("memory") && <LibRow route={{ page: "memory" }} icon={<Brain size={16} strokeWidth={1.5} />} label="Memory" onNavigate={onNavigate} />}
        {features.has("mcp") && <LibRow route={{ page: "mcp" }} icon={<Server size={16} strokeWidth={1.5} />} label="MCP servers" onNavigate={onNavigate} />}
        {features.has("skills") && <LibRow route={{ page: "skills", id: null }} icon={<BookOpen size={16} strokeWidth={1.5} />} label="Skills" onNavigate={onNavigate} />}
        {features.has("bundles") && <LibRow route={{ page: "connectors", id: null }} icon={<Boxes size={16} strokeWidth={1.5} />} label="Bundles" onNavigate={onNavigate} />}
        {boot?.account && !boot.account.personal && <LibRow route={{ page: "people" }} icon={<Users size={16} strokeWidth={1.5} />} label="People" onNavigate={onNavigate} />}
        <LibRow route={{ page: "activity" }} icon={<Activity size={16} strokeWidth={1.5} />} label="Activity ledger" onNavigate={onNavigate} />
      </div>

      <div className="border-t border-subtle px-2 py-2">
        {clerkEnabled() && (
          <Suspense fallback={null}>
            <AccountFooter />
          </Suspense>
        )}
        {boot && <Spend usdToday={boot.spendToday.usd} cap={boot.spendToday.capUsd} />}
        <div className="flex items-center gap-1">
          <ConnectionMenu />
          <IconButton label="Settings (⌘,)" onClick={() => useUI.setState({ settingsOpen: true })}>
            <SettingsIcon size={16} strokeWidth={1.5} />
          </IconButton>
        </div>
      </div>
      {newChannel && <NewChannelDialog onClose={() => setNewChannel(false)} />}
    </nav>
  );
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between pr-1">
      <h3 className="section-title">{children}</h3>
      {action && <div className="pt-3 touch:pt-1">{action}</div>}
    </div>
  );
}

function Row({
  selected,
  onClick,
  icon,
  label,
  hint,
  sub,
  waiting,
  unread,
  working,
}: {
  selected: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  /** Quiet second word after the name, e.g. "Shared by Alice". */
  hint?: string;
  sub?: string;
  waiting?: number;
  unread?: boolean;
  working?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? "page" : undefined}
      className={cx(
        "relative flex h-row w-full items-center gap-2 rounded-md px-2 text-left transition-colors duration-fast focus-visible:outline-offset-[-2px] touch:h-[44px]",
        selected ? "bg-accent-soft text-text" : "hover:bg-surface-2 active:bg-surface-3",
      )}
    >
      {selected && <span aria-hidden className="absolute bottom-1.5 left-0 top-1.5 w-0.5 rounded-full bg-accent-text" />}
      {icon}
      <span className={cx("min-w-0 flex-1 truncate", unread && !waiting ? "font-medium text-text" : "text-text")}>
        {label}
        {hint && <span className="ml-1.5 text-xs font-normal text-subtle">{hint}</span>}
      </span>
      {sub && <span className="sr-only">{sub}</span>}
      {working && !waiting && (
        <span title="Working" aria-label="Working" className="inline-flex">
          <Dot status="working" size={6} />
        </span>
      )}
      {!!waiting && waiting > 0 ? (
        <span
          aria-label={`${waiting} waiting on you`}
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-waiting px-1 text-xs text-waiting-text"
        >
          {waiting}
        </span>
      ) : unread ? (
        <span aria-label="Unread" className="h-1.5 w-1.5 rounded-full bg-[var(--text)]" />
      ) : null}
    </button>
  );
}

function LibRow({ route, icon, label, onNavigate }: { route: Route; icon: React.ReactNode; label: string; onNavigate?: () => void }) {
  const cur = useUI((s) => s.route);
  const selected = cur.page === route.page;
  return (
    <Row
      selected={selected}
      onClick={() => {
        go(route);
        onNavigate?.();
      }}
      icon={<span className="text-muted">{icon}</span>}
      label={label}
    />
  );
}

function Spend({ usdToday, cap }: { usdToday: number; cap: number | null }) {
  const pct = cap ? Math.min(100, (usdToday / cap) * 100) : 0;
  const over = cap != null && usdToday >= cap;
  return (
    <div className="px-2 pb-2">
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted">Spend today</span>
        <span className={over ? "text-waiting-text" : "text-text"}>
          {usd(usdToday)}
          {cap != null && <span className="text-subtle"> of {usd(cap)}</span>}
        </span>
      </div>
      {cap != null && (
        <div className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-surface-3" aria-hidden>
          <div className={cx("h-full", over ? "bg-status-over-budget" : "bg-accent-text")} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

