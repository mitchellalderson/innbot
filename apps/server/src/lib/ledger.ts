// Activity ledger (§5.5): append-only, tamper-evident. hash = sha256(prevHash + "\n" + canonical(body)).
// One chain per workspace (accounts §8): seq counts per workspace, so each can verify its own chain alone.
// Format 1 rows were written before accounts and hash without the user columns; they are never rewritten.
import { asc, desc } from "drizzle-orm";
import type { LedgerEntry } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs } from "../db/scope";
import { canonical, sha256 } from "./crypto";
import { newId } from "./ids";
import { maybeActor, me, ws } from "./tenant";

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

/** Format 2 adds who did it and for whom, so those are covered by the hash too. */
export interface LedgerBodyV2 extends LedgerBody {
  orgId: string;
  actorUserId: string | null;
  initiatorUserId: string | null;
  agentId: string | null;
}

export const hashEntry = (prevHash: string, body: LedgerBody | LedgerBodyV2) => sha256(`${prevHash}\n${canonical(body)}`);

type Row = LedgerBody & {
  prevHash: string;
  hash: string;
  format?: number;
  orgId?: string;
  actorUserId?: string | null;
  initiatorUserId?: string | null;
  agentId?: string | null;
};

const bodyOf = (e: Row): LedgerBody | LedgerBodyV2 => {
  const v1: LedgerBody = { seq: e.seq, id: e.id, kind: e.kind, summary: e.summary, actor: e.actor, ref: e.ref, data: e.data ?? null, createdAt: e.createdAt };
  if ((e.format ?? 1) === 1) return v1;
  return { ...v1, orgId: e.orgId!, actorUserId: e.actorUserId ?? null, initiatorUserId: e.initiatorUserId ?? null, agentId: e.agentId ?? null };
};

/** Verifies one workspace's chain in seq order. Returns the first bad seq, or null when intact. */
export const verifyChain = (entries: Row[]): number | null => {
  let prev = GENESIS;
  let expectSeq = 1;
  for (const e of entries) {
    if (e.seq !== expectSeq || e.prevHash !== prev || hashEntry(prev, bodyOf(e)) !== e.hash) return e.seq;
    prev = e.hash;
    expectSeq++;
  }
  return null;
};

/** Appends are serialised per workspace in-process, so seq and prevHash never race. */
const chains = new Map<string, Promise<unknown>>();

/**
 * Appends one entry to the current workspace's chain. `actor` is "user" or an agent slug; the human
 * behind it comes from context: the request's user, or the run's initiator.
 */
export const appendLedger = (entry: {
  kind: Kind;
  summary: string;
  actor: string;
  ref?: { type: string; id: string } | null;
  data?: unknown;
  agentId?: string | null;
}) => {
  const orgId = ws();
  const userId = maybeActor()?.userId ?? null;
  const prior = chains.get(orgId) ?? Promise.resolve();
  const p = prior.then(async () => {
    const d = db();
    const t = schema.ledger;
    const [last] = await d.select().from(t).where(inWs(t)).orderBy(desc(t.seq)).limit(1);
    const body: LedgerBodyV2 = {
      seq: (last?.seq ?? 0) + 1,
      id: newId("led"),
      kind: entry.kind,
      summary: entry.summary,
      actor: entry.actor,
      ref: entry.ref ?? null,
      data: entry.data ?? null,
      createdAt: new Date().toISOString(),
      orgId,
      actorUserId: entry.actor === "user" ? userId : null,
      initiatorUserId: userId,
      agentId: entry.agentId ?? null,
    };
    const prevHash = last?.hash ?? GENESIS;
    const hash = hashEntry(prevHash, body);
    await d.insert(t).values({ ...body, format: 2, prevHash, hash });
    return { ...body, prevHash, hash };
  });
  chains.set(
    orgId,
    p.catch(() => undefined),
  );
  return p;
};

/**
 * The current workspace's chain, verified whole. The entries shown are the user's own (what they did
 * or what ran for them) plus entries from before accounts and workspace events with no user.
 */
export const readLedger = async () => {
  const t = schema.ledger;
  const rows = await db().select().from(t).where(inWs(t)).orderBy(asc(t.seq));
  const bad = verifyChain(rows.map((r) => ({ ...r, data: r.data ?? null })));
  const uid = me();
  const visible = rows.filter((r) => r.format === 1 || r.initiatorUserId === uid || r.actorUserId === uid || (!r.initiatorUserId && !r.actorUserId));
  return { intact: bad === null, count: rows.length, entries: visible as LedgerEntry[] };
};

