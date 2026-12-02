import { useEffect, useState } from "react";
import { useApp } from "../store/app";
import { loadPeople, usePeople } from "../store/people";
import { api, ApiError } from "../lib/api";
import { openChannel } from "../store/ui";
import { Avatar, Button, Dialog, Field, cx } from "./ui";

export function NewChannelDialog({ onClose }: { onClose: () => void }) {
  const agents = useApp((s) => s.agents);
  const order = useApp((s) => s.agentOrder);
  const [slug, setSlug] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [people, setPeople] = useState<string[]>([]);
  const everyone = usePeople((s) => s.people);
  const account = useApp((s) => s.boot?.account);
  // Only a shared workspace has teammates to add.
  const shared = account?.authMode === "clerk" && !account.personal;
  const teammates = (everyone ?? []).filter((p) => p.id !== account?.userId);
  useEffect(() => {
    if (shared) void loadPeople();
  }, [shared]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const valid = /^[a-z0-9][a-z0-9-]{0,40}$/.test(slug);
  const list = order.map((id) => agents[id]).filter((a): a is NonNullable<typeof a> => !!a && !a.archived);

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const c = await api.createChannel({
        body: { slug, title: slug.replace(/-/g, " ").replace(/^./, (x) => x.toUpperCase()), leadAgentId: members[0], memberAgentIds: members, ...(people.length ? { memberUserIds: people } : {}) },
      });
      openChannel(c.id);
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't create the channel.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="New channel"
      onClose={onClose}
      footer={
        <>
          {err && <p className="mr-auto text-sm text-danger-text">{err}</p>}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid || members.length === 0} loading={busy} onClick={create}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" help="Lowercase letters, numbers and dashes." error={slug && !valid ? "Use lowercase letters, numbers and dashes." : null}>
          <div className="flex items-center gap-1">
            <span className="font-mono text-subtle">#</span>
            <input autoFocus className="input" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder="launch-week" />
          </div>
        </Field>
        <div>
          <p className="label">Agents</p>
          <p className="mb-2 text-sm text-muted">The first one you pick leads and answers when nobody is mentioned.</p>
          <div className="max-h-[220px] overflow-y-auto rounded-md border border-subtle">
            {list.map((a) => {
              const on = members.includes(a.id);
              return (
                <label key={a.id} className={cx("flex h-row cursor-pointer items-center gap-2 px-2 hover:bg-surface-2", on && "bg-accent-soft")}>
                  <input type="checkbox" checked={on} onChange={() => setMembers(on ? members.filter((m) => m !== a.id) : [...members, a.id])} className="accent-[var(--accent)]" />
                  <Avatar name={a.name} avatar={a.avatar} />
                  <span className="text-text">{a.name}</span>
                  {members[0] === a.id && <span className="ml-auto text-xs text-subtle">Lead</span>}
                </label>
              );
            })}
          </div>
        </div>
        {shared && (
          <div>
            <p className="label">People</p>
            {teammates.length === 0 ? (
              <p className="text-sm text-muted">Nobody else is in this workspace yet. Teammates show up once they sign in.</p>
            ) : (
              <>
                <p className="mb-2 text-sm text-muted">Optional. With more than one person here, agents answer only when @mentioned.</p>
                <div className="max-h-[180px] overflow-y-auto rounded-md border border-subtle">
                  {teammates.map((p) => {
                    const on = people.includes(p.id);
                    return (
                      <label key={p.id} className={cx("flex h-row cursor-pointer items-center gap-2 px-2 hover:bg-surface-2", on && "bg-accent-soft")}>
                        <input type="checkbox" checked={on} onChange={() => setPeople(on ? people.filter((x) => x !== p.id) : [...people, p.id])} className="accent-[var(--accent)]" />
                        <Avatar name={p.name} avatar={{ seed: p.handle, color: "var(--text-muted)" }} />
                        <span className="text-text">{p.name}</span>
                        <span className="text-sm text-subtle">@{p.handle}</span>
                      </label>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
