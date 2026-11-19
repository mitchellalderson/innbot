// Living docs: workspace markdown documents the agents maintain section by section.
// Every save writes a version row (body after the save, author, note) and a ledger entry.
import { desc, eq, isNull, or, sql } from "drizzle-orm";
import type { Doc, DocVersion } from "@innbot/shared";
import { db, schema } from "../db/client";
import { editable, inWs, mine, ours, owned, TEAM_OWNER, tenant } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";

type DocRow = typeof schema.docs.$inferSelect;
type VersionRow = typeof schema.docVersions.$inferSelect;

export const toDoc = (r: DocRow): Doc => ({
  id: r.id,
  slug: r.slug,
  title: r.title,
  body: r.body,
  ownerAgentId: r.ownerAgentId,
  version: r.version,
  updatedAt: r.updatedAt.toISOString(),
  updatedBy: r.updatedBy,
  tainted: r.tainted,
});

export const toDocVersion = (r: VersionRow): DocVersion => ({
  id: r.id,
  docId: r.docId,
  version: r.version,
  body: r.body,
  author: r.author,
  authorAgentId: r.authorAgentId,
  note: r.note,
  section: r.section,
  unverified: r.unverified,
  runId: r.runId,
  createdAt: r.createdAt.toISOString(),
});

// ---------- Sections (pure) ----------

export interface Section {
  heading: string;
  /** Text under the heading, without the heading line, trimmed. */
  content: string;
}

/** Splits markdown into the text before the first `## ` heading and its `## ` sections. Ignores fenced code. */
export const splitSections = (body: string): { preamble: string; sections: Section[] } => {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const pre: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && !line.startsWith("###")) sections.push({ heading: m[1]!, lines: [] });
    else if (sections.length) sections[sections.length - 1]!.lines.push(line);
    else pre.push(line);
  }
  return { preamble: pre.join("\n").trim(), sections: sections.map((s) => ({ heading: s.heading, content: s.lines.join("\n").trim() })) };
};

export const joinSections = (preamble: string, sections: Section[]) =>
  [preamble.trim(), ...sections.map((s) => `## ${s.heading}\n\n${s.content}`.trimEnd())].filter(Boolean).join("\n\n") + "\n";

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export type SectionEdit = { section?: string; content: string; whole?: boolean };
export type SectionResult = { ok: true; body: string; section: string | null; mode: "replaced" | "appended" | "whole" } | { ok: false; error: string };

/**
 * Applies one edit: replace a `## ` section's content, or append it as a new section when it doesn't exist.
 * `section` may be omitted when `content` starts with its own `## Heading` line. The whole doc is only
 * replaced when `whole` is set.
 */
export const applySectionEdit = (body: string, edit: SectionEdit): SectionResult => {
  if (edit.whole) return { ok: true, body: edit.content.trim() + "\n", section: null, mode: "whole" };
  let content = edit.content.replace(/\r\n/g, "\n").trim();
  let heading = edit.section?.replace(/^#+\s*/, "").trim();
  // Content that starts with its own heading line: use it as the section (or drop it if it repeats `section`).
  const first = /^##\s+(.+?)\s*#*\s*(\n|$)/.exec(content);
  if (first && !content.startsWith("###")) {
    if (!heading) heading = first[1]!;
    if (norm(first[1]!) === norm(heading)) content = content.slice(first[0].length).trim();
  }
  if (!heading) return { ok: false, error: "Name the section to update (a `## ` heading), or set whole=true to replace the whole doc." };
  if (splitSections(content).sections.length) {
    return { ok: false, error: "The content holds another `## ` heading. Update one section per call; use `###` for sub-headings." };
  }
  const { preamble, sections } = splitSections(body);
  const i = sections.findIndex((s) => norm(s.heading) === norm(heading!));
  if (i >= 0) {
    sections[i] = { heading: sections[i]!.heading, content };
    return { ok: true, body: joinSections(preamble, sections), section: sections[i]!.heading, mode: "replaced" };
  }
  sections.push({ heading, content });
  return { ok: true, body: joinSections(preamble, sections), section: heading, mode: "appended" };
};

// ---------- Rows ----------

/** A doc by id or slug. */
export const getDocRow = async (ref: string) => {
  const [row] = await db()
    .select()
    .from(schema.docs)
    .where(ours(schema.docs, or(eq(schema.docs.id, ref), eq(schema.docs.slug, ref.replace(/^\//, "").toLowerCase())), isNull(schema.docs.deletedAt)))
    // The team's doc wins over a personal one with the same slug.
    .orderBy(sql`${schema.docs.ownerUserId} = ${TEAM_OWNER} desc`);
  return row ?? null;
};

export const listDocRows = () => db().select().from(schema.docs).where(ours(schema.docs, isNull(schema.docs.deletedAt))).orderBy(schema.docs.title);

/** What deleting a doc affects (shown before the user confirms). */
export const docDeleteImpact = async (doc: typeof schema.docs.$inferSelect) => {
  const versions = await db().select({ id: schema.docVersions.id }).from(schema.docVersions).where(inWs(schema.docVersions, eq(schema.docVersions.docId, doc.id)));
  const routines = await db().select({ id: schema.routines.id, name: schema.routines.name, prompt: schema.routines.prompt }).from(schema.routines).where(mine(schema.routines));
  const mentions = (t: string) => t.toLowerCase().includes(doc.slug) || t.toLowerCase().includes(doc.title.toLowerCase());
  return { versions: versions.length, routines: routines.filter((r) => mentions(r.prompt)).map(({ id, name }) => ({ id, name })) };
};

/** Deletes a doc for good from the user's view. The row stays as a tombstone; versions are removed. */
export const deleteDoc = async (doc: typeof schema.docs.$inferSelect) => {
  await db().transaction(async (tx) => {
    await tx.delete(schema.docVersions).where(inWs(schema.docVersions, eq(schema.docVersions.docId, doc.id)));
    await tx.update(schema.docs).set({ deletedAt: new Date(), body: "" }).where(editable(schema.docs, eq(schema.docs.id, doc.id)));
  });
  await appendLedger({ kind: "doc", summary: `Deleted doc ${doc.title}`, actor: "user", ref: { type: "doc", id: doc.id } });
};

export const docHistory = async (docId: string) =>
  (await db().select().from(schema.docVersions).where(inWs(schema.docVersions, eq(schema.docVersions.docId, docId))).orderBy(desc(schema.docVersions.version))).map(toDocVersion);

export interface SaveInput {
  docId: string;
  body: string;
  author: string;
  authorAgentId?: string | null;
  note: string;
  section?: string | null;
  unverified?: boolean;
  runId?: string | null;
}

/** Writes a new version and moves the doc to it. Serialised per process so versions never race. */
let chain: Promise<unknown> = Promise.resolve();
export const saveDoc = (input: SaveInput): Promise<{ doc: Doc; version: DocVersion }> => {
  const p = chain.then(async () => {
    const out = await db().transaction(async (tx) => {
      const [cur] = await tx.select().from(schema.docs).where(ours(schema.docs, eq(schema.docs.id, input.docId)));
      if (!cur) throw new Error("Doc not found");
      const version = cur.version + 1;
      const now = new Date();
      const [v] = await tx
        .insert(schema.docVersions)
        .values({
          ...tenant(),
          id: newId("dv"),
          docId: cur.id,
          version,
          body: input.body,
          author: input.author,
          authorAgentId: input.authorAgentId ?? null,
          note: input.note.trim() || "Updated",
          section: input.section ?? null,
          unverified: !!input.unverified,
          runId: input.runId ?? null,
          createdAt: now,
        })
        .returning();
      const [d] = await tx
        .update(schema.docs)
        .set({ body: input.body, version, updatedAt: now, updatedBy: input.author, tainted: !!input.unverified })
        .where(ours(schema.docs, eq(schema.docs.id, cur.id)))
        .returning();
      return { doc: toDoc(d!), version: toDocVersion(v!) };
    });
    const what = out.version.section ? `${out.doc.title} · ${out.version.section}` : out.doc.title;
    await appendLedger({
      kind: "doc",
      summary: `${input.author === "user" ? "You" : input.author} updated ${what}${out.version.unverified ? " (unverified)" : ""}`,
      actor: input.author,
      ref: { type: "doc", id: out.doc.id },
      data: { version: out.version.version, note: out.version.note, runId: out.version.runId },
    });
    bus.publish({ type: "doc.updated", doc: out.doc });
    return out;
  });
  chain = p.catch(() => undefined);
  return p;
};

/** Creates a doc with its first version, if the slug is free. Returns null when it already exists. */
export const createDoc = async (input: { slug: string; title: string; body: string; ownerAgentId: string | null; author: string; note: string; team?: boolean }) => {
  if (await getDocRow(input.slug)) return null;
  const id = newId("doc");
  await db().transaction(async (tx) => {
    await tx.insert(schema.docs).values({ ...owned(), ...(input.team ? { ownerUserId: TEAM_OWNER } : {}), id, slug: input.slug, title: input.title, body: input.body, ownerAgentId: input.ownerAgentId, version: 1, updatedBy: input.author });
    await tx.insert(schema.docVersions).values({ ...tenant(), id: newId("dv"), docId: id, version: 1, body: input.body, author: input.author, note: input.note });
  });
  await appendLedger({ kind: "doc", summary: `Created ${input.title}`, actor: input.author, ref: { type: "doc", id } });
  return (await getDocRow(id))!;
};
