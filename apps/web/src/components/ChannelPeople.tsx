// People in a topic channel (accounts phase 2): who's here, and inviting teammates. With more than one
// person, agents answer only when @mentioned, so the header says so.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UserPlus } from "lucide-react";
import type { Channel } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { useApp } from "../store/app";
import { loadPeople, usePeople } from "../store/people";
import { Avatar, Button, Tooltip } from "./ui";
import { toast } from "./Toasts";

const personAvatar = (handle: string) => ({ seed: handle, color: "var(--text-muted)" });

export function ChannelPeople({ channel }: { channel: Channel }) {
  const people = usePeople((s) => s.people);
  const byId = usePeople((s) => s.byId);
  const account = useApp((s) => s.boot?.account);
  const me = account?.userId;
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    void loadPeople();
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const here = channel.memberUserIds ?? [];
  const candidates = (people ?? []).filter((p) => !here.includes(p.id));
  // Local mode and personal workspaces hold only you. A shared workspace keeps the button even before
  // teammates have signed in, so inviting people is findable.
  const shared = account?.authMode === "clerk" && !account.personal;
  if (!people || (!shared && here.length <= 1)) return null;

  const invite = async () => {
    setBusy(true);
    try {
      const c = await api.addPeople({ params: { id: channel.id }, body: { userIds: picked } });
      useApp.setState((s) => ({ channels: { ...s.channels, [c.id]: c } }));
      setPicked([]);
      setOpen(false);
    } catch (e) {
      toast({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't invite them." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {here.length > 1 && (
        <div className="flex items-center -space-x-1">
          {here.slice(0, 5).map((id) => {
            const p = byId[id];
            const name = id === me ? "You" : (p?.name ?? "A teammate");
            return (
              <Tooltip key={id} text={name} side="bottom">
                <span tabIndex={0} className="inline-flex rounded-full ring-2 ring-[var(--bg)]" aria-label={name}>
                  <Avatar name={p?.name ?? "?"} avatar={personAvatar(p?.handle ?? id)} size={22} />
                </span>
              </Tooltip>
            );
          })}
          {here.length > 5 && <span className="pl-2 text-xs text-subtle">+{here.length - 5}</span>}
        </div>
      )}
      {/* A team channel holds everyone: nobody to invite. */}
      {!channel.team && <button
        ref={btn}
        type="button"
        className="btn btn-ghost btn-sm"
        aria-expanded={open}
        title={here.length > 1 ? "With more than one person here, agents answer only when @mentioned." : undefined}
        onClick={() => {
          const r = btn.current?.getBoundingClientRect();
          if (r) setPos({ x: r.left, y: r.bottom + 4 });
          setOpen(!open);
        }}
      >
        <UserPlus size={14} strokeWidth={1.75} /> People
      </button>}
      {open && !channel.team &&
        createPortal(
          <div
            ref={pop}
            onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
            className="fixed z-dropdown w-[min(280px,calc(100vw-32px))] rounded-lg border border-subtle bg-surface-2 p-2 fade-in"
            style={{ left: Math.max(16, Math.min(pos.x, window.innerWidth - 296)), top: pos.y }}
          >
            {candidates.length === 0 ? (
              <p className="p-2 text-sm text-muted">
                {people.length <= 1 ? "Nobody else is in this workspace yet. Teammates show up once they sign in." : "Everyone in the workspace is already here."}
              </p>
            ) : (
              <>
                <p className="px-1 pb-1 text-sm text-muted">Invite teammates. With more than one person here, agents answer only when @mentioned.</p>
                <div className="max-h-[220px] overflow-y-auto">
                  {candidates.map((p) => (
                    <label key={p.id} className="flex h-row cursor-pointer items-center gap-2 rounded-sm px-1 hover:bg-surface-3 touch:h-[44px]">
                      <input
                        type="checkbox"
                        className="accent-[var(--accent)]"
                        checked={picked.includes(p.id)}
                        onChange={() => setPicked(picked.includes(p.id) ? picked.filter((x) => x !== p.id) : [...picked, p.id])}
                      />
                      <Avatar name={p.name} avatar={personAvatar(p.handle)} />
                      <span className="text-text">{p.name}</span>
                      <span className="text-sm text-subtle">@{p.handle}</span>
                    </label>
                  ))}
                </div>
                <Button variant="primary" size="sm" className="mt-2 w-full" disabled={!picked.length} loading={busy} onClick={() => void invite()}>
                  {picked.length ? `Invite ${picked.length}` : "Invite"}
                </Button>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
