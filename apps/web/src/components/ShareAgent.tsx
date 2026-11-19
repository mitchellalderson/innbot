// Sharing an agent for use only (accounts phase 2, §13): the owner picks who may talk to it. Whoever
// it's shared with sees its name, description and their own chat with it, never its setup.
import { useEffect, useState } from "react";
import type { Agent, AgentSharing, Person } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { loadBootstrap } from "../store/app";
import { openChannel, useUI } from "../store/ui";
import { Avatar, Button, Spinner, Toggle } from "./ui";

/** The Share section of the agent sheet. Shown to the owner when there's someone to share with. */
export function SharePanel({ agent }: { agent: Agent }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [sharing, setSharing] = useState<AgentSharing | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([api.people(), api.agentSharing({ params: { id: agent.id } })])
      .then(([p, s]) => {
        if (!live) return;
        setPeople(p);
        setSharing(s);
      })
      .catch(() => live && setPeople([]));
    return () => {
      live = false;
    };
  }, [agent.id]);

  const others = (people ?? []).filter((p) => !p.isYou);
  if (agent.isDefault || (people && others.length === 0)) return null;

  const save = async (next: AgentSharing) => {
    const before = sharing;
    setSharing(next);
    setSaving(true);
    setError(null);
    try {
      setSharing(await api.setAgentSharing({ params: { id: agent.id }, body: next }));
      void loadBootstrap();
    } catch (e) {
      setSharing(before);
      setError(e instanceof ApiError ? e.message : "Couldn't save sharing.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Share" className="flex flex-col gap-3 border-t border-subtle pt-5">
      <div className="flex items-center gap-2">
        <h3 className="text-base font-medium text-text">Share</h3>
        {saving && <Spinner size={12} />}
      </div>
      <p className="text-sm text-muted">
        People you share it with can talk to it in their own chat. They never see its setup, tools, connectors or memory, and it uses their own keys.
      </p>
      {!sharing ? (
        <div className="flex py-2"><Spinner size={14} /></div>
      ) : (
        <>
          <Toggle label="Everyone in this workspace" checked={sharing.workspace} onChange={(v) => save({ ...sharing, workspace: v })} />
          {!sharing.workspace && (
            <div className="flex flex-col gap-1">
              {others.map((p) => {
                const on = sharing.userIds.includes(p.id);
                return (
                  <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 hover:bg-surface-2">
                    <input
                      type="checkbox"
                      className="accent-[var(--accent)]"
                      checked={on}
                      onChange={() => save({ ...sharing, userIds: on ? sharing.userIds.filter((u) => u !== p.id) : [...sharing.userIds, p.id] })}
                    />
                    <Avatar name={p.name} avatar={{ seed: p.handle, color: "var(--text-muted)" }} size={16} />
                    <span className="text-base text-text">{p.name}</span>
                    <span className="text-sm text-subtle">@{p.handle}</span>
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
      {error && <p className="text-sm text-danger-text">{error}</p>}
    </section>
  );
}

/** What someone an agent is shared with sees instead of the settings form. */
export function SharedAgentView({ agent }: { agent: Agent }) {
  const close = () => useUI.setState({ agentSheet: null });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Avatar name={agent.name} avatar={agent.avatar} size={32} />
        <div className="min-w-0">
          <p className="text-md font-medium text-text">{agent.name}</p>
          <p className="text-sm text-muted">@{agent.slug} · {agent.team ? "Team agent" : `Shared by ${agent.ownerName ?? "a teammate"}`}</p>
        </div>
      </div>
      {agent.description && <p className="text-base text-text">{agent.description}</p>}
      <p className="text-sm text-muted">
        {agent.team
          ? "Everyone in the workspace uses it, and admins change its setup. It works with your own keys and accounts. What you tell it in your own chat stays yours; what it learns in team channels is shared with the team."
          : `You can talk to it and @mention it. Its setup is private to ${agent.ownerName ?? "its owner"}. It works with your own keys and accounts, and what it learns about you stays yours.`}
      </p>
      <div>
        <Button
          variant="primary"
          onClick={() => {
            close();
            openChannel(agent.dmChannelId);
          }}
        >
          Open chat
        </Button>
      </div>
    </div>
  );
}
