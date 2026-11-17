// Library › Skills (§3.5): know-how agents read with open_skill, in the SKILL.md format. A draft does
// nothing until you publish it. Delete shows who it affects first.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, BookOpen, ChevronRight } from "lucide-react";
import { parseSkillMd, renderSkillMd, type Skill } from "@innbot/shared";
import { api, ApiError } from "../lib/api";
import { relTime } from "../lib/format";
import { go } from "../store/ui";
import { Button, Dialog, Dot, EmptyState, PageHeader, Spinner, cx } from "../components/ui";
import { Markdown } from "../components/Markdown";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

const SOURCE_WORD: Record<Skill["source"], string> = { seed: "Built in", user: "Yours", agent: "From an agent", offer: "Saved from a run" };

const NEW_SKILL = renderSkillMd({ name: "my-skill", description: "What it's for, and when to open it.", body: "# My skill\n\n1. First step.\n2. Then this." });

function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[820px] px-6 py-8 max-md:px-4 max-md:pt-5 max-md:pb-[calc(20px+env(safe-area-inset-bottom))]">{children}</div>
    </div>
  );
}

export function SkillsPage({ id }: { id: string | null }) {
  return id ? <SkillDetail key={id} id={id} /> : <SkillList />;
}

function StatusWord({ status }: { status: Skill["status"] }) {
  return status === "published" ? (
    <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="done" />Published</span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-muted"><Dot status="idle" />Draft · not used yet</span>
  );
}

function SkillList() {
  const [list, setList] = useState<Skill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    api.listSkills().then(setList, (e) => setError(msg(e)));
  }, []);
  const create = async () => {
    setCreating(true);
    try {
      const s = await api.createSkill({ body: { markdown: NEW_SKILL } });
      go({ page: "skills", id: s.id });
    } catch (e) {
      setError(msg(e));
      setCreating(false);
    }
  };
  return (
    <PageFrame>
      <PageHeader
        title="Skills"
        sub="Know-how your agents read when a task matches. Drafts do nothing until you publish them."
        actions={<Button variant="primary" loading={creating} onClick={create}>New skill</Button>}
      />
      {error && <p className="text-base text-danger-text">{error}</p>}
      {!list && !error && <Spinner />}
      {list && list.length === 0 && (
        <EmptyState icon={<BookOpen size={20} strokeWidth={1.5} />} title="No skills yet">
          After a long piece of work, you'll be offered to save it as a skill.
        </EmptyState>
      )}
      <div className="flex flex-col gap-2">
        {list?.map((s) => (
          <button key={s.id} type="button" onClick={() => go({ page: "skills", id: s.id })} className="card flex w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-fast hover:bg-surface-1">
            <div className="min-w-0 flex-1">
              <div className="font-mono text-base text-text">{s.name}</div>
              <div className="truncate text-sm text-muted">{s.description}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <StatusWord status={s.status} />
                <span className="text-muted">{SOURCE_WORD[s.source]}</span>
                <span className="text-subtle">Updated {relTime(s.updatedAt)}</span>
              </div>
            </div>
            <ChevronRight size={16} strokeWidth={1.5} className="shrink-0 text-subtle" aria-hidden />
          </button>
        ))}
      </div>
    </PageFrame>
  );
}

function SkillDetail({ id }: { id: string }) {
  const [skill, setSkill] = useState<Skill | null>(null);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [impact, setImpact] = useState<{ agents: { id: string; name: string }[]; allSkillsAgents: number } | null>(null);

  const load = useCallback(() => {
    api.getSkill({ params: { id } }).then((s) => {
      setSkill(s);
      setText(renderSkillMd(s));
    }, (e) => setError(msg(e)));
  }, [id]);
  useEffect(load, [load]);

  const act = async (what: string, fn: () => Promise<Skill | void>) => {
    setBusy(what);
    setError(null);
    try {
      const s = await fn();
      if (s) {
        setSkill(s);
        setText(renderSkillMd(s));
      }
      return true;
    } catch (e) {
      setError(msg(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const back = (
    <button type="button" onClick={() => go({ page: "skills", id: null })} className="mb-4 inline-flex items-center gap-1.5 rounded-sm text-sm text-muted hover:text-text">
      <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
      Skills
    </button>
  );
  if (!skill) return <PageFrame>{back}{error ? <p className="text-base text-danger-text">{error}</p> : <Spinner />}</PageFrame>;

  const parsed = parseSkillMd(text);
  const parseError = "error" in parsed ? parsed.error : null;
  const changed = text !== renderSkillMd(skill);

  return (
    <PageFrame>
      {back}
      <PageHeader
        title={<span className="font-mono">{skill.name}</span>}
        sub={skill.description}
        actions={
          skill.status === "published" ? (
            <Button loading={busy === "status"} onClick={() => act("status", () => api.unpublishSkill({ params: { id } }))}>Unpublish</Button>
          ) : (
            <Button variant="primary" loading={busy === "status"} disabled={editing && changed} onClick={() => act("status", () => api.publishSkill({ params: { id } }))}>Publish</Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <StatusWord status={skill.status} />
        <span className="text-muted">{SOURCE_WORD[skill.source]}</span>
        {skill.status === "draft" && <span className="text-muted">Agents can't see it until you publish it.</span>}
      </div>

      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea aria-label="SKILL.md" className="input min-h-[420px] font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          {parseError && <p className="text-sm text-danger-text">{parseError}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => { setText(renderSkillMd(skill)); setEditing(false); }}>Cancel</Button>
            <Button variant="primary" loading={busy === "save"} disabled={!changed || !!parseError} onClick={async () => { if (await act("save", () => api.updateSkill({ params: { id }, body: { markdown: text } }))) setEditing(false); }}>Save</Button>
          </div>
        </div>
      ) : (
        <div className="card px-5 py-4">
          <Markdown text={skill.body} />
        </div>
      )}
      {error && <p className="mt-3 text-sm text-danger-text">{error}</p>}

      {!editing && (
        <div className="mt-4 flex items-center gap-2">
          <Button size="sm" onClick={() => setEditing(true)}>Edit</Button>
          <Button size="sm" variant="ghost" className="!text-danger-text" loading={busy === "impact"} onClick={() => act("impact", async () => setImpact(await api.skillDeleteImpact({ params: { id } })))}>Delete</Button>
        </div>
      )}

      {impact && (
        <Dialog
          title={`Delete ${skill.name}?`}
          onClose={() => setImpact(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setImpact(null)}>Cancel</Button>
              <Button variant="danger" onClick={async () => { setImpact(null); if (await act("delete", () => api.deleteSkill({ params: { id } }).then(() => undefined))) go({ page: "skills", id: null }); }}>Delete</Button>
            </>
          }
        >
          <ImpactText impact={impact} published={skill.status === "published"} />
        </Dialog>
      )}
    </PageFrame>
  );
}

function ImpactText({ impact, published }: { impact: { agents: { id: string; name: string }[]; allSkillsAgents: number }; published: boolean }) {
  if (!published) return <p>It's a draft, so no agent uses it. This can't be undone.</p>;
  const parts: string[] = [];
  if (impact.agents.length) parts.push(`${impact.agents.map((a) => a.name).join(", ")} ${impact.agents.length === 1 ? "lists" : "list"} it by name`);
  if (impact.allSkillsAgents) parts.push(`${impact.allSkillsAgents} ${impact.allSkillsAgents === 1 ? "agent uses" : "agents use"} all skills`);
  return (
    <p className={cx(parts.length ? "" : "text-muted")}>
      {parts.length ? `${parts.join("; ")}. They stop seeing it from their next run.` : "No agent uses it."} This can't be undone.
    </p>
  );
}
