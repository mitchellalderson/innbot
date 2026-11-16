// Activity ledger (§5.5): append-only, tamper-evident. hash = sha256(prevHash + "\n" + canonical(body)).
import { asc, desc } from "drizzle-orm";
import type { LedgerEntry } from "@innbot/shared";
import { db, schema } from "../db/client";
import { canonical, sha256 } from "./crypto";
import { newId } from "./ids";

export const GENESIS = "0".repeat(64);

type Kind = LedgerEntry["kind"];

export interface LedgerBody {
  seq: number;
  id: string;
  kind: string;
  summary: string;
  actor: string;
  ref: { type: string; id: string } | null;
  data: unknown;
  createdAt: string;
}

export const hashEntry = (prevHash: string, body: LedgerBody) => sha256(`${prevHash}\n${canonical(body)}`);

/** Verifies a chain in seq order. Returns the first bad seq, or null when intact. */
export const verifyChain = (entries: (LedgerBody & { prevHash: string; hash: string })[]): number | null => {
  let prev = GENESIS;
  let expectSeq = 1;
  for (const e of entries) {
    const body: LedgerBody = {
      seq: e.seq,
      id: e.id,
      kind: e.kind,
      summary: e.summary,
      actor: e.actor,
      ref: e.ref,
      data: e.data ?? null,
      createdAt: e.createdAt,
    };
    if (e.seq !== expectSeq || e.prevHash !== prev || hashEntry(prev, body) !== e.hash) return e.seq;
    prev = e.hash;
    expectSeq++;
  }
  return null;
};

let chain: Promise<unknown> = Promise.resolve();

/** Appends one entry. Appends are serialised in-process so seq and prevHash never race. */
export const appendLedger = (entry: {
  kind: Kind;
  summary: string;
  actor: string;
  ref?: { type: string; id: string } | null;
  data?: unknown;
}) => {
  const p = chain.then(async () => {
    const d = db();
    const [last] = await d.select().from(schema.ledger).orderBy(desc(schema.ledger.seq)).limit(1);
    const body: LedgerBody = {
      seq: (last?.seq ?? 0) + 1,
      id: newId("led"),
      kind: entry.kind,
      summary: entry.summary,
      actor: entry.actor,
      ref: entry.ref ?? null,
      data: entry.data ?? null,
      createdAt: new Date().toISOString(),
    };
    const prevHash = last?.hash ?? GENESIS;
    const hash = hashEntry(prevHash, body);
    await d.insert(schema.ledger).values({ ...body, prevHash, hash });
    return { ...body, prevHash, hash };
  });
  chain = p.catch(() => undefined);
  return p;
};

export const readLedger = async () => {
  const rows = await db().select().from(schema.ledger).orderBy(asc(schema.ledger.seq));
  const bad = verifyChain(rows.map((r) => ({ ...r, data: r.data ?? null })));
  return { intact: bad === null, count: rows.length, entries: rows as LedgerEntry[] };
};
