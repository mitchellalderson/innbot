import { beforeAll, describe, expect, it } from "vitest";
import { db, initDb, schema } from "../src/db/client";
import { appendLedger, readLedger } from "../src/lib/ledger";
import { and, eq } from "drizzle-orm";
import { asSystem, withActor } from "../src/lib/tenant";

// Tampering stands in for someone with DB access, so it bypasses tenant scoping.
const raw = <T>(fn: () => T) => asSystem(fn);

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

describe("ledger hash chain", () => {
  it("appends in order and verifies intact", async () => {
    await Promise.all([
      appendLedger({ kind: "approval", summary: "Approved once", actor: "user", data: { a: 1 } }),
      appendLedger({ kind: "grant", summary: "Always allow", actor: "user" }),
      appendLedger({ kind: "memory_write", summary: "Saved a note", actor: "scout", ref: { type: "memory", id: "m1" } }),
    ]);
    const l = await readLedger();
    expect(l.count).toBe(3);
    expect(l.intact).toBe(true);
    expect(l.entries.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(l.entries[1]!.prevHash).toBe(l.entries[0]!.hash);
  });
  it("keeps one chain per workspace and records who acted", async () => {
    const other = { orgId: "ws_b", userId: "usr_b", role: "owner" as const };
    const e = await withActor(other, () => appendLedger({ kind: "secret", summary: "Secret X set", actor: "user" }));
    expect(e).toMatchObject({ seq: 1, orgId: "ws_b", actorUserId: "usr_b", initiatorUserId: "usr_b" });
    const theirs = await withActor(other, () => readLedger());
    expect(theirs).toMatchObject({ intact: true, count: 1 });
    expect((await readLedger()).count).toBe(3); // ws_local's chain is untouched
  });
  it("detects an edited row", async () => {
    await raw(() => db().update(schema.ledger).set({ summary: "Denied" }).where(and(eq(schema.ledger.orgId, "ws_local"), eq(schema.ledger.seq, 2))));
    expect((await readLedger()).intact).toBe(false);
  });
  it("detects a deleted row", async () => {
    await raw(() => db().update(schema.ledger).set({ summary: "Always allow" }).where(and(eq(schema.ledger.orgId, "ws_local"), eq(schema.ledger.seq, 2))));
    expect((await readLedger()).intact).toBe(true);
    await raw(() => db().delete(schema.ledger).where(and(eq(schema.ledger.orgId, "ws_local"), eq(schema.ledger.seq, 2))));
    expect((await readLedger()).intact).toBe(false);
  });
});
