// People in the workspace (accounts phase 2): who's here, the channels you share with each of them
// and the agents they've shared with you. Admins can remove someone. Inviting happens in Clerk, from
// the workspace menu in the sidebar footer.
import { useEffect, useMemo, useState } from "react";
import { Hash, Users } from "lucide-react";
import type { Person } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { useApp } from "../store/app";
import { loadPeople, usePeople } from "../store/people";
import { openChannel } from "../store/ui";
import { Avatar, Button, EmptyState, PageHeader } from "../components/ui";
import { toast } from "../components/Toasts";

const ROLE: Record<Person["role"], string | null> = { owner: "Owner", admin: "Admin", member: null };

function PersonAvatar({ p }: { p: Person }) {
  if (p.imageUrl) return <img src={p.imageUrl} alt="" width={32} height={32} className="h-8 w-8 shrink-0 rounded-full object-cover" />;
  return <Avatar name={p.name} avatar={{ seed: p.handle, color: "var(--text-muted)" }} size={32} />;
}

function PersonRow({ p, canRemove }: { p: Person; canRemove: boolean }) {
  const allChannels = useApp((s) => s.channels);
  const allAgents = useApp((s) => s.agents);
  const channels = useMemo(() => Object.values(allChannels).filter((c) => c.kind === "topic" && !c.archived && (c.memberUserIds ?? []).includes(p.id)), [allChannels, p.id]);
  const agents = useMemo(() => Object.values(allAgents).filter((a) => !a.archived && a.ownerUserId === p.id), [allAgents, p.id]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    setBusy(true);
    try {
      await api.removeMember({ params: { userId: p.id } });
      toast({ kind: "done", text: `${p.name} was removed from the workspace.` });
      await loadPeople(true);
    } catch (e) {
      toast({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't remove them." });
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <li className="flex gap-3 border-b border-subtle px-2 py-4 last:border-b-0">
      <PersonAvatar p={p} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-md text-text">{p.name}</span>
          {p.isYou && <span className="text-sm text-subtle">you</span>}
          {ROLE[p.role] && <span className="rounded-sm bg-surface-2 px-1.5 text-xs text-muted">{ROLE[p.role]}</span>}
        </div>
        <div className="truncate text-sm text-subtle">
          <span className="font-mono">@{p.handle}</span>
          {p.email && <span> · {p.email}</span>}
        </div>
        {!p.isYou && (channels.length > 0 || agents.length > 0) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {channels.map((c) => (
              <button key={c.id} type="button" onClick={() => openChannel(c.id)} className="btn btn-ghost btn-sm gap-1 text-muted">
                <Hash size={12} strokeWidth={1.75} />
                {c.slug}
              </button>
            ))}
            {agents.map((a) => (
              <button key={a.id} type="button" onClick={() => openChannel(a.dmChannelId)} className="btn btn-ghost btn-sm gap-1.5 text-muted">
                <Avatar name={a.name} avatar={a.avatar} size={14} />
                {a.name}
              </button>
            ))}
          </div>
        )}
        {confirming && (
          <div className="mt-3 rounded-md border border-subtle bg-surface-1 p-3">
            <p className="text-sm text-text">Remove {p.name} from the workspace?</p>
            <p className="mt-1 text-sm text-muted">Their agents, routines and files are archived, their keys deleted, and they leave every channel.</p>
            <div className="mt-3 flex gap-2">
              <Button variant="danger" size="sm" loading={busy} onClick={() => void remove()}>
                Remove
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
      {canRemove && !p.isYou && !confirming && p.role !== "owner" && (
        <Button variant="ghost" size="sm" className="shrink-0 self-start" onClick={() => setConfirming(true)}>
          Remove
        </Button>
      )}
    </li>
  );
}

export function PeoplePage() {
  const people = usePeople((s) => s.people);
  const account = useApp((s) => s.boot?.account);
  const isAdmin = account?.role === "owner" || account?.role === "admin";

  useEffect(() => {
    void loadPeople(true);
  }, []);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">
        <PageHeader
          title="People"
          sub={`Everyone in ${account?.workspaceName ?? "this workspace"}. Shown under each person: channels you share and agents they've shared with you.${isAdmin ? " Invite people from the workspace menu at the bottom of the sidebar." : ""}`}
        />
        {people && people.length <= 1 ? (
          <EmptyState icon={<Users size={20} strokeWidth={1.5} />} title="Just you so far.">
            {isAdmin ? "Invite teammates from the workspace menu at the bottom of the sidebar." : null}
          </EmptyState>
        ) : (
          <ul>
            {(people ?? []).map((p) => (
              <PersonRow key={p.id} p={p} canRemove={isAdmin} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
