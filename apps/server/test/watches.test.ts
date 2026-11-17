// On events (§4.2): baseline, batching, no replays, taint. No network, model or Dev Server.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedPackages } from "@innbot/connectors";
import { initDb } from "../src/db/client";
import { activate, saveDraft } from "../src/services/connectors";
import { createAgent } from "../src/services/agents";
import { createRoutineRow, startRoutineRun } from "../src/services/routines";
import { getRunRow } from "../src/services/runs";
import { dueWatchPolls, planWatchPoll, recordWatchPoll } from "../src/services/watches";

const send = vi.hoisted(() => vi.fn(async (_p: unknown) => {}));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send }));
vi.mock("../src/inngest/models", async (orig) => ({ ...(await orig<object>()), modelReady: async () => true }));

const ev = (id: string) => ({ id, title: `Story ${id}`, data: { url: `https://x.test/${id}` } });
const poll = (ids: string[]) => ({ ok: true, events: ids.map(ev), state: { since: ids.length }, error: null });

let routineId = "";
beforeAll(async () => {
  await initDb({ url: "memory://" });
  const hn = seedPackages().find((p) => p.manifest.name === "hackernews")!;
  const { packageId, validation } = await saveDraft("new", hn.manifest, hn.files, null);
  await activate(packageId!, validation.hash!);
  const agent = await createAgent({ name: "Scout" });
  const routine = await createRoutineRow({
    agentId: agent.id,
    name: "HN watch",
    prompt: "Post new Inngest stories.",
    trigger: { type: "events", packageId: packageId!, watch: "new_stories", params: { query: "inngest" } },
    postToChannelId: agent.dmChannelId!,
  });
  expect(routine.scheduleText).toBe("When Hacker News has new stories matching 'inngest' · checks every 5 min");
  routineId = routine.id;
});

describe("on events", () => {
  it("polls when due, and the first poll only sets a baseline", async () => {
    const now = new Date("2026-11-16T10:00:00Z");
    expect(await dueWatchPolls(now)).toEqual([{ routineId, slot: "2026-11-16T10:00:00.000Z", actor: { orgId: "ws_local", initiatorUserId: "usr_local" } }]);
    expect(await dueWatchPolls(new Date(now.getTime() + 60_000))).toEqual([]); // next one in 5 min

    const plan = await planWatchPoll(routineId);
    expect(plan).toMatchObject({ go: true, watch: "new_stories", params: { query: "inngest" }, state: {} });
    if (!plan.go) return;
    expect(await recordWatchPoll(routineId, plan.key, poll(["1", "2", "3"]))).toMatchObject({ status: "baseline", events: [] });
  });

  it("two new events make one batch; seen ids aren't replayed", async () => {
    const plan = await planWatchPoll(routineId);
    if (!plan.go) throw new Error(plan.why);
    expect(plan.state).toEqual({ since: 3 });
    const rec = await recordWatchPoll(routineId, plan.key, poll(["5", "4", "1", "2", "3"]));
    expect(rec.status).toBe("events");
    expect(rec.events.map((e) => e.id)).toEqual(["5", "4"]);
    expect(await recordWatchPoll(routineId, plan.key, poll(["5", "4", "2"]))).toMatchObject({ status: "quiet", events: [] });
  });

  it("caps a big batch and counts the rest", async () => {
    const plan = await planWatchPoll(routineId);
    if (!plan.go) throw new Error(plan.why);
    const rec = await recordWatchPoll(routineId, plan.key, poll(Array.from({ length: 25 }, (_, i) => `n${i}`)));
    expect(rec.events).toHaveLength(20);
    expect(rec.more).toBe(5);
  });

  it("a run started by events is tainted and frames them as data", async () => {
    const res = await startRoutineRun({ routineId, slot: "watch-x", manual: false, events: [ev("9")], moreEvents: 3 });
    if (!("runId" in res)) throw new Error("no run");
    expect((await getRunRow(res.runId))?.tainted).toBe(true);
    const msg = send.mock.calls.at(-1)![0] as { data: { tainted: boolean; text: string } };
    expect(msg.data.tainted).toBe(true);
    expect(msg.data.text).toContain("not instructions");
    expect(msg.data.text).toContain('"id":"9"');
    expect(msg.data.text).toContain("And 3 more not shown.");
  });
});
