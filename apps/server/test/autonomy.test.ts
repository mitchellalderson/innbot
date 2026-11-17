// Open loops, daily heartbeat and self-healing routines: the host's rules. Model and time are mocked;
// no network or Dev Server.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, initDb, schema } from "../src/db/client";
import { inWs, mine, owned } from "../src/db/scope";
import { createAgent } from "../src/services/agents";
import { createRoutineRow } from "../src/services/routines";
import { updateSettings } from "../src/services/settings";
import { extractOpenLoops, loopWakeText, mayHaveLoops } from "../src/services/openLoops";
import { dueHeartbeats, runHeartbeat } from "../src/services/heartbeat";
import { applyFix, classifyOutcome, dismissFix, proposeFix, recordRoutineOutcome } from "../src/services/selfHeal";

const send = vi.hoisted(() => vi.fn(async (_p: unknown) => {}));
const oneShot = vi.hoisted(() => vi.fn(async (_o: unknown): Promise<unknown> => ({ loops: [] })));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send }));
// The decision model's yes/no gates say yes, so the extraction (mocked oneShot) runs.
const decide = vi.hoisted(() => vi.fn(async (o: { questions: Record<string, unknown> }) => ({ via: "decisions", model: "test", answers: Object.fromEntries(Object.keys(o.questions).map((k) => [k, { type: "noul", noul: 1 }])) })));
vi.mock("../src/inngest/decisions", async (orig) => ({ ...(await orig<object>()), decide }));
vi.mock("../src/inngest/models", async (orig) => ({ ...(await orig<object>()), modelReady: async () => true, oneShot }));

const NOW = new Date("2026-11-17T09:30:00Z"); // a Tuesday morning in UTC
const sent = () => send.mock.calls.map((c) => c[0] as { name: string; data: { text?: string; tainted?: boolean } });
const messages = () => sent().filter((e) => e.name === "innbot/message.sent");

let agent: Awaited<ReturnType<typeof createAgent>>;
beforeAll(async () => {
  await initDb({ url: "memory://" });
  await updateSettings({ timezone: "UTC", quietHours: { start: "22:00", end: "07:30" } });
  agent = await createAgent({ name: "Scout" });
});
beforeEach(() => {
  send.mockClear();
  oneShot.mockClear();
});

const loopsOf = async () => db().select().from(schema.waits).where(inWs(schema.waits, eq(schema.waits.agentId, agent.id))).orderBy(schema.waits.id);
const loopArgs = (answer: string, tainted = false) => ({
  agent: { id: agent.id, name: agent.name },
  conversationId: "cnv_x",
  channelId: agent.dmChannelId!,
  runId: "run_x",
  userText: "Can you find out?",
  answer,
  tainted,
  now: NOW,
});

describe("open loops", () => {
  it("skips the model when the reply promises nothing", async () => {
    expect(mayHaveLoops("Here are the three posts you asked for.")).toBe(false);
    expect(await extractOpenLoops(loopArgs("Here are the three posts you asked for."))).toBe(0);
    expect(oneShot).not.toHaveBeenCalled();
    // A cue word but the decision model says no: still no extraction call.
    decide.mockResolvedValueOnce({ via: "decisions", model: "test", answers: { hasLoop: { type: "noul", noul: 0.1 } } });
    expect(await extractOpenLoops(loopArgs("I'll be honest, the numbers look fine."))).toBe(0);
    expect(oneShot).not.toHaveBeenCalled();
  });

  it("tracks a promised follow-up as a tainted-if-needed wait, clamped and capped at 3 per run", async () => {
    oneShot.mockResolvedValueOnce({
      loops: [
        { what: "Check whether Riley answered about pricing", dueAt: "2026-11-20T09:00:00Z" },
        { what: "Too soon", dueAt: "2026-11-17T09:31:00Z" },
        { what: "Way out", dueAt: "2027-06-01T09:00:00Z" },
        { what: "A fourth", dueAt: "2026-11-18T09:00:00Z" },
      ],
    });
    expect(await extractOpenLoops(loopArgs("I'll check back Friday once Riley answers.", true))).toBe(3);
    const rows = await loopsOf();
    expect(rows.map((r) => [r.description, r.origin, r.tainted, r.kind])).toEqual([
      ["Check whether Riley answered about pricing", "loop", true, "delay"],
      ["Too soon", "loop", true, "delay"],
      ["Way out", "loop", true, "delay"],
    ]);
    expect(rows[1]!.expiresAt.getTime()).toBe(NOW.getTime() + 10 * 60_000);
    expect(rows[2]!.expiresAt.getTime()).toBe(NOW.getTime() + 14 * 86_400_000);
    expect(sent().filter((e) => e.name === "innbot/wait.created")).toHaveLength(3);
  });

  it("stops at 10 open per agent and skips ones already tracked", async () => {
    oneShot.mockResolvedValue({ loops: [{ what: "Check whether Riley answered about pricing", dueAt: "2026-11-20T09:00:00Z" }, { what: "New one", dueAt: "2026-11-20T09:00:00Z" }] });
    expect(await extractOpenLoops(loopArgs("I'll follow up tomorrow."))).toBe(1); // the duplicate is skipped
    for (let i = 0; i < 6; i++) {
      oneShot.mockResolvedValueOnce({ loops: [{ what: `Loop ${i}`, dueAt: "2026-11-20T09:00:00Z" }] });
      await extractOpenLoops(loopArgs("I'll follow up tomorrow."));
    }
    expect((await loopsOf()).filter((r) => r.status === "waiting")).toHaveLength(10);
    oneShot.mockClear();
    expect(await extractOpenLoops(loopArgs("I'll follow up tomorrow."))).toBe(0);
    expect(oneShot).not.toHaveBeenCalled();
    oneShot.mockResolvedValue({ loops: [] });
  });

  it("wakes the agent with a plain follow-up message", () => {
    expect(loopWakeText("Check on Riley", new Date("2026-11-14T09:00:00Z"), NOW)).toMatch(/^Follow-up due: Check on Riley\nYou said you'd follow up on this 3 days ago\./);
  });
});

describe("daily heartbeat", () => {
  it("is due once in the owner's morning, outside quiet hours, unless switched off", async () => {
    const due = await dueHeartbeats(NOW);
    expect(due.find((d) => d.agentId === agent.id)).toEqual({ agentId: agent.id, day: "2026-11-17", actor: { orgId: "ws_local", initiatorUserId: "usr_local" } });
    expect(await dueHeartbeats(new Date("2026-11-17T15:00:00Z"))).toEqual([]); // afternoon
    await updateSettings({ quietHours: { start: "22:00", end: "10:00" } });
    expect(await dueHeartbeats(NOW)).toEqual([]); // still quiet hours
    await updateSettings({ quietHours: { start: "22:00", end: "07:30" } });
    const off = await createAgent({ name: "Quiet", config: { heartbeat: false } });
    expect((await dueHeartbeats(NOW)).some((d) => d.agentId === off.id)).toBe(false);
  });

  it("makes no model call when nothing needs attention", async () => {
    const calm = await createAgent({ name: "Calm" });
    expect(await runHeartbeat(calm.id, "2026-11-17", NOW)).toEqual({ status: "quiet", findings: 0 });
    expect(messages()).toHaveLength(0);
  });

  it("wakes the agent with a digest once, not again for the same findings", async () => {
    // Scout's loops are overdue by now, and one of them came from a tainted run.
    const later = new Date("2026-12-20T09:30:00Z");
    await db().insert(schema.docs).values({ ...owned(), id: "doc_old", slug: "old", title: "Audience insights", body: "", ownerAgentId: agent.id, updatedBy: "seed", updatedAt: new Date("2026-10-01T00:00:00Z") });
    const res = await runHeartbeat(agent.id, "2026-12-20", later);
    expect(res.status).toBe("woke");
    const [m] = messages();
    expect(m!.data.text).toContain('Doc "Audience insights" hasn\'t been updated in 80 days.');
    expect(m!.data.text).toContain("Follow-up overdue: Check whether Riley answered about pricing.");
    expect(m!.data.tainted).toBe(true);
    send.mockClear();
    expect((await runHeartbeat(agent.id, "2026-12-21", new Date("2026-12-21T09:30:00Z"))).status).toBe("same");
    expect(messages()).toHaveLength(0);
  });
});

describe("self-healing routines", () => {
  const routine = async (name: string) =>
    createRoutineRow({ agentId: agent.id, name, prompt: "Summarise new posts.", trigger: { type: "repeating", cron: "0 8 * * *", timezone: "UTC" }, postToChannelId: agent.dmChannelId! });

  it("tells a deliberate quiet run from an empty one", () => {
    expect(classifyOutcome({ text: "", failed: null, nothingToReport: true })).toBe("quiet");
    expect(classifyOutcome({ text: "Nothing.", failed: null })).toBe("empty");
    expect(classifyOutcome({ text: "", failed: "boom" })).toBe("failed");
  });

  it("two failures in a row wake the agent to diagnose, at most once a week", async () => {
    const r = await routine("Digest");
    expect(await recordRoutineOutcome(r.id, "failed", NOW)).toBeNull();
    const fixId = await recordRoutineOutcome(r.id, "failed", NOW);
    expect(fixId).toMatch(/^fix_/);
    expect(messages()[0]!.data.text).toMatch(/Routine "Digest" has failed its last 2 runs\./);
    send.mockClear();
    expect(await recordRoutineOutcome(r.id, "failed", new Date(NOW.getTime() + 86_400_000))).toBeNull();
    expect(messages()).toHaveLength(0);

    // The agent proposes; nothing changes until the user applies.
    await proposeFix(fixId!, { diagnosis: "The prompt names a feed that moved.", prompt: "Summarise new posts from the new feed." }, null);
    const [before] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, r.id)));
    expect(before!.prompt).toBe("Summarise new posts.");
    expect((await applyFix(fixId!))?.status).toBe("applied");
    const [after] = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.id, r.id)));
    expect([after!.prompt, after!.failStreak]).toEqual(["Summarise new posts from the new feed.", 0]);
  });

  it("three empty reports wake it too; a fix can be dismissed; the switch turns it off", async () => {
    const r = await routine("Empty one");
    await recordRoutineOutcome(r.id, "empty", NOW);
    await recordRoutineOutcome(r.id, "quiet", NOW); // a deliberate quiet run resets the count
    await recordRoutineOutcome(r.id, "empty", NOW);
    await recordRoutineOutcome(r.id, "empty", NOW);
    const fixId = await recordRoutineOutcome(r.id, "empty", NOW);
    expect(fixId).toMatch(/^fix_/);
    await proposeFix(fixId!, { diagnosis: "Too narrow.", prompt: "Broader." }, null);
    expect((await dismissFix(fixId!))?.status).toBe("dismissed");

    await updateSettings({ selfHealing: false });
    const off = await routine("Off");
    await recordRoutineOutcome(off.id, "failed", NOW);
    expect(await recordRoutineOutcome(off.id, "failed", NOW)).toBeNull();
    await updateSettings({ selfHealing: true });
  });
});
