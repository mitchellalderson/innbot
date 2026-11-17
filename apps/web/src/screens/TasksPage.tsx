import { useEffect } from "react";
import { ListChecks } from "lucide-react";
import type { TaskItem } from "@innbot/shared";
import { relTime } from "../lib/format";
import { loadTasks, useApp } from "../store/app";
import { openChannel, useUI } from "../store/ui";
import { Avatar, Dot, EmptyState, PageHeader, cx } from "../components/ui";

type Group = TaskItem["group"];

const SECTIONS: { group: Group; title: string }[] = [
  { group: "needs_you", title: "Needs you" },
  { group: "running", title: "Running" },
  { group: "queued", title: "Queued" },
  { group: "held", title: "Held (outbox)" },
  { group: "waiting", title: "Waiting" },
  { group: "scheduled", title: "Scheduled" },
  { group: "failed", title: "Failed recently" },
];

function GroupDot({ group }: { group: Group }) {
  switch (group) {
    case "needs_you":
      return <Dot status="needs_you" />;
    case "running":
      return <Dot status="working" />;
    case "failed":
      return <Dot status="failed" />;
    case "held":
    case "waiting":
      return <Dot status="needs_you" className="opacity-70" />;
    default:
      return <Dot status="queued" />;
  }
}

function open(item: TaskItem) {
  if (item.ref.type === "routine") {
    useUI.setState({ routineEditor: { routineId: item.ref.id } });
  } else if (item.channelId) {
    openChannel(item.channelId);
  }
}

function Row({ item }: { item: TaskItem }) {
  const agent = useApp((s) => (item.agentId ? s.agents[item.agentId] : undefined));
  const clickable = item.ref.type === "routine" || !!item.channelId;
  return (
    <button
      type="button"
      disabled={!clickable}
      onClick={() => open(item)}
      className={cx(
        "flex h-[40px] w-full items-center gap-3 rounded-md px-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-focus touch:h-[44px]",
        clickable && "hover:bg-surface-1",
      )}
    >
      <GroupDot group={item.group} />
      <span className="min-w-0 flex-1 truncate text-base text-text">{item.title}</span>
      {agent && (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-sm text-muted">
          <Avatar name={agent.name} avatar={agent.avatar} size={16} />
          {agent.name}
        </span>
      )}
      <span className="w-[64px] shrink-0 text-right text-sm text-subtle">{relTime(item.at)}</span>
    </button>
  );
}

export function TasksPage() {
  const tasks = useApp((s) => s.tasks);

  useEffect(() => {
    void loadTasks().catch(() => undefined);
  }, []);

  const sections = SECTIONS.map((s) => ({ ...s, items: (tasks ?? []).filter((t) => t.group === s.group) })).filter((s) => s.items.length > 0);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
        <PageHeader title="Tasks" sub="Everything in progress or waiting, across agents and channels." />
        {sections.length === 0 ? (
          tasks && <EmptyState icon={<ListChecks size={20} strokeWidth={1.5} />} title="Nothing waiting or running." />
        ) : (
          <div className="flex flex-col gap-6">
            {sections.map((s) => (
              <section key={s.group}>
                <h2 className="px-2 pb-1 text-xs text-subtle">
                  {s.title} · {s.items.length}
                </h2>
                {s.items.map((t) => (
                  <Row key={t.id} item={t} />
                ))}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
