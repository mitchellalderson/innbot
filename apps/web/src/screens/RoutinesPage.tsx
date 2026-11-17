import { useEffect, useMemo, useState } from "react";
import { Plus, Repeat } from "lucide-react";
import { loadRoutines, useApp } from "../store/app";
import { useUI } from "../store/ui";
import { RoutineRow } from "../components/RoutineRow";
import { Button, EmptyState, PageHeader } from "../components/ui";

export function RoutinesPage() {
  const routines = useApp((s) => s.routines);
  const agents = useApp((s) => s.agents);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void loadRoutines()
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  const groups = useMemo(() => {
    const byAgent = new Map<string, typeof list>();
    const list = Object.values(routines);
    for (const r of list) byAgent.set(r.agentId, [...(byAgent.get(r.agentId) ?? []), r]);
    return [...byAgent.entries()]
      .map(([agentId, items]) => ({
        agentId,
        name: agents[agentId]?.name ?? "Unknown agent",
        items: items.sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [routines, agents]);

  const openNew = () => useUI.setState({ routineEditor: { routineId: null } });

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
        <PageHeader
          title="Routines"
          sub="Scheduled work for your agents. Results post where you choose."
          actions={
            <Button variant="primary" icon={<Plus size={14} strokeWidth={1.75} />} onClick={openNew}>
              New routine
            </Button>
          }
        />
        {groups.length === 0 ? (
          loaded && (
            <EmptyState icon={<Repeat size={20} strokeWidth={1.5} />} title="No routines yet">
              Create one to have an agent do something on a schedule.
            </EmptyState>
          )
        ) : (
          <div className="flex flex-col gap-6">
            {groups.map((g) => (
              <section key={g.agentId}>
                <h2 className="px-2 pb-1 text-xs text-subtle">{g.name}</h2>
                <div className="flex flex-col">
                  {g.items.map((r) => (
                    <RoutineRow key={r.id} routine={r} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
