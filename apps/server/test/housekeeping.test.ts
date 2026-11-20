// Housekeeping: nightly memory tidy-up (personal and team) (merge, undo, trust rules) and stale doc sections (no model
// call when nothing needs attention, one wake per doc per week). Model, time and Inngest are mocked.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, initDb, schema } from "../src/db/client";
import { TEAM_OWNER, tenant } from "../src/db/scope";
import { createAgent } from "../src/services/agents";
import { createDoc } from "../src/services/docs";
import { isoWeek, listConsolidations, memoryGroups, tidyAllFor, tidyGroup, undoConsolidation } from "../src/services/memoryTidy";
import { recordAndWake, reviewDoc } from "../src/services/docRefresh";

const oneShot = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn(async (_p: unknown) => {}));
vi.mock("../src/inngest/models", async (orig) => ({ ...(await orig<object>()), oneShot, modelReady: async () => true }));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send }));

const day = (n: number) => new Date(Date.UTC(2026, 10, n, 9));
const mem = async (id: string, text: string, o: { unverified?: boolean; pinned?: boolean; at: Date; agentId?: string }) =>
  db().insert(schema.memories).values({ ...tenant(), userId: "usr_local", id, scope: "shared", agentId: o.agentId ?? null, text, unverified: !!o.unverified, pinned: !!o.pinned, createdAt: o.at, updatedAt: o.at });
const row = async (id: string) => (await db().select().from(schema.memories).where(and(eq(schema.memories.orgId, "ws_local"), eq(schema.memories.id, id))))[0]!;

let strategistId = "";
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(day(16));
  await initDb({ url: "memory://" });
  await createAgent({ name: "Chief", isDefault: true });
  strategistId = (await createAgent({ name: "Strategist" })).id;
});
beforeEach(() => oneShot.mockReset());

describe("memory tidy-up", () => {
  it("merges duplicates (soft delete), keeps kept and verified notes, and undoes", async () => {
    await mem("m_dev_v", "We sell to developers", { at: day(1) });
    await mem("m_dev_u", "Our buyers are developers", { at: day(5), unverified: true });
    await mem("m_calm_k", "Brand voice is calm", { at: day(2), pinned: true });
    await mem("m_calm", "Our tone is calm and plain", { at: day(6) });
    await mem("m_price", "Pricing starts at $20", { at: day(3) });
    await mem("m_price2", "Pricing starts at $25", { at: day(7), unverified: true });
    oneShot.mockResolvedValueOnce({
      merges: [
        { ids: [0, 3], text: "Developers buy from us (from a web page)" },
        { ids: [1, 4], text: "Calm, plain voice" },
      ],
      flags: [
        { id: 2, kind: "contradicted", newer: 5, reason: "newer note says $25" }, // unverified can't doubt verified
        { id: 1, kind: "outdated", newer: null, reason: "old" }, // kept notes are never flagged
      ],
    });

    const week = isoWeek(day(16));
    expect(week).toBe("2026-W47");
    expect(await tidyAllFor(week)).toEqual({ merged: 2, flagged: 0 });

    // The verified note survives, untouched: unverified text never lands on it.
    expect(await row("m_dev_v")).toMatchObject({ text: "We sell to developers", deletedAt: null });
    expect(await row("m_dev_u")).toMatchObject({ consolidatedInto: "m_dev_v" });
    expect((await row("m_dev_u")).deletedAt).not.toBeNull();
    // The kept note survives and isn't rewritten.
    expect(await row("m_calm_k")).toMatchObject({ text: "Brand voice is calm", deletedAt: null, flag: null });
    expect(await row("m_calm")).toMatchObject({ consolidatedInto: "m_calm_k" });
    expect(await row("m_price")).toMatchObject({ flag: null, deletedAt: null });

    const home = await db().select().from(schema.posts).where(and(eq(schema.posts.orgId, "ws_local"), eq(schema.posts.kind, "system")));
    expect(home.find((p) => p.text === "Tidied memory: merged 2")?.attachments).toEqual([{ type: "page_link", page: "memory", label: "Tidied memory: merged 2" }]);

    // Same week again, and next week with nothing new: no model call.
    await tidyAllFor(week);
    await tidyAllFor(isoWeek(day(23)));
    expect(oneShot).toHaveBeenCalledTimes(1);

    const [c] = await listConsolidations();
    expect(c).toMatchObject({ groupKey: "shared", merged: 2, undone: false });
    expect(await undoConsolidation(c!.id)).toMatchObject({ undone: true });
    expect(await row("m_dev_u")).toMatchObject({ deletedAt: null, consolidatedInto: null });
    expect(await row("m_calm")).toMatchObject({ deletedAt: null, consolidatedInto: null });
  });

  it("merged text replaces the survivor only when trust matches, and verified newer notes flag older ones", async () => {
    const a = strategistId;
    await mem("p1", "Launch is in March", { at: day(1), agentId: a });
    await mem("p2", "Launch moved to May", { at: day(8), agentId: a });
    await mem("p3", "Competitor X is cheap", { at: day(2), agentId: a });
    await mem("p4", "X is the cheapest competitor", { at: day(3), agentId: a });
    await db().update(schema.memories).set({ scope: "agent_private" }).where(and(eq(schema.memories.orgId, "ws_local"), eq(schema.memories.agentId, a)));
    oneShot.mockResolvedValueOnce({
      // Oldest first: p1, p3, p4, p2.
      merges: [{ ids: [1, 2], text: "Competitor X is the cheapest" }],
      flags: [{ id: 0, kind: "contradicted", newer: 3, reason: "launch moved to May" }],
    });
    expect(await tidyAllFor(isoWeek(day(30)))).toEqual({ merged: 1, flagged: 1 });
    expect(await row("p4")).toMatchObject({ text: "Competitor X is the cheapest" });
    expect(await row("p1")).toMatchObject({ flag: "contradicted", flagNote: "launch moved to May" });
  });
});

describe("team memory tidy-up", () => {
  it("merges the team's duplicates as the keeper, and admins see it to undo", async () => {
    const team = async (id: string, text: string, at: Date) =>
      db().insert(schema.memories).values({ ...tenant(), userId: TEAM_OWNER, id, scope: "shared", agentId: null, text, unverified: false, createdAt: at, updatedAt: at });
    await team("t_a", "Restate is a competitor", day(1));
    await team("t_b", "We compete with Restate", day(2));
    oneShot.mockResolvedValueOnce({ merges: [{ ids: [0, 1], text: "Restate is a competitor" }], flags: [] });
    expect(await memoryGroups(TEAM_OWNER)).toEqual(["shared"]);
    expect(await tidyGroup("shared", "2026-11-16", TEAM_OWNER)).toMatchObject({ merged: 1 });
    expect((await row("t_a")).consolidatedInto).toBe("t_b"); // the newer of two verified notes survives
    // A second run the same night changes nothing and costs nothing.
    expect(await tidyGroup("shared", "2026-11-16", TEAM_OWNER)).toBeNull();
    expect(oneShot).toHaveBeenCalledTimes(1);
    expect((await listConsolidations()).some((c) => c.lines.some((l) => l.includes("Restate")))).toBe(true);
  });
});

describe("stale doc sections", () => {
  it("no model call and no wake when nothing is stale or newer", async () => {
    const doc = (await createDoc({ slug: "brief", title: "Positioning brief", body: "## Audience\n\nDevelopers.\n", ownerAgentId: strategistId, author: "seed", note: "Start" }))!;
    // Nothing newer than the section: every memory was touched before it was written.
    await db().update(schema.memories).set({ updatedAt: new Date(doc.updatedAt.getTime() - 86400_000) }).where(eq(schema.memories.orgId, "ws_local"));
    const now = new Date(doc.updatedAt.getTime() + 86400_000);
    const plan = (await reviewDoc(doc.id, "2026-W60", now))!;
    expect(plan).toMatchObject({ stale: [], checked: false });
    expect(oneShot).not.toHaveBeenCalled();
    expect(await recordAndWake(plan, "2026-W60")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("wakes the owning agent once a week with the stale sections", async () => {
    const doc = (await createDoc({ slug: "aud", title: "Audience insights", body: "## Segments\n\nIndie devs.\n\n## Channels\n\nHN.\n", ownerAgentId: strategistId, author: "seed", note: "Start" }))!;
    const created = doc.updatedAt.getTime();
    await db().update(schema.docVersions).set({ createdAt: new Date(created - 40 * 86400_000) }).where(and(eq(schema.docVersions.orgId, "ws_local"), eq(schema.docVersions.docId, doc.id)));
    // Every section is stale by age alone, so no model call is needed.
    const plan = (await reviewDoc(doc.id, "2026-W61", new Date(created)))!;
    expect(plan.stale.map((s) => s.section)).toEqual(["Segments", "Channels"]);
    expect(plan.stale[0]!.reason).toBe("not updated in 40 days");
    expect(oneShot).not.toHaveBeenCalled();

    expect(await recordAndWake(plan, "2026-W61")).toMatch(/^run_/);
    expect(await recordAndWake(plan, "2026-W61")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    const msg = (send.mock.calls[0]![0] as { data: { text: string; agentId: string } }).data;
    expect(msg.agentId).toBe(strategistId);
    expect(msg.text).toContain("- Segments: not updated in 40 days");
    expect(await reviewDoc(doc.id, "2026-W61", new Date(created))).toBeNull();
  });
});
