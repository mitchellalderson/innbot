import { monotonicFactory } from "ulid";

const next = monotonicFactory();

/** Sortable id with a short type prefix, e.g. "post_01J…". */
export const newId = (prefix: string) => `${prefix}_${next().toLowerCase()}`;

export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
export const isoNow = () => new Date().toISOString();

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "agent";

export const truncate = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
