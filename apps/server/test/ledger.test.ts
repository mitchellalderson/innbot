import { beforeAll, describe, expect, it } from "vitest";
import { db, initDb, schema } from "../src/db/client";
import { appendLedger, readLedger } from "../src/lib/ledger";
import { eq } from "drizzle-orm";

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
  it("detects an edited row", async () => {
    await db().update(schema.ledger).set({ summary: "Denied" }).where(eq(schema.ledger.seq, 2));
    expect((await readLedger()).intact).toBe(false);
  });
  it("detects a deleted row", async () => {
    await db().update(schema.ledger).set({ summary: "Always allow" }).where(eq(schema.ledger.seq, 2));
    expect((await readLedger()).intact).toBe(true);
    await db().delete(schema.ledger).where(eq(schema.ledger.seq, 2));
    expect((await readLedger()).intact).toBe(false);
  });
});
