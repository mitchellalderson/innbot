// Living docs cache: the list and each opened doc, kept fresh by `doc.updated` stream events.
import { create } from "zustand";
import type { Doc } from "@innbot/shared";
import { api } from "../lib/api";

type DocsState = {
  docs: Record<string, Doc>;
  loaded: boolean;
  /** Bumped on every doc.updated, so open history panels refetch. */
  rev: Record<string, number>;
};

export const useDocs = create<DocsState>(() => ({ docs: {}, loaded: false, rev: {} }));

export function docUpdated(doc: Doc) {
  const s = useDocs.getState();
  useDocs.setState({ docs: { ...s.docs, [doc.id]: doc }, rev: { ...s.rev, [doc.id]: (s.rev[doc.id] ?? 0) + 1 } });
}

export async function loadDocs() {
  const list = await api.listDocs();
  useDocs.setState({ docs: Object.fromEntries(list.map((d) => [d.id, d])), loaded: true });
  return list;
}

/** A doc by id or slug from the cache. */
export function findDoc(docs: Record<string, Doc>, ref: string) {
  return docs[ref] ?? Object.values(docs).find((d) => d.slug === ref);
}
