import { describe, expect, it } from "vitest";
import { dueSlot, inQuietHours, nextRuns, quietEndsAt, scheduleText, slotOf } from "../src/lib/schedule";

const daily8 = { type: "repeating" as const, cron: "0 8 * * *", timezone: "UTC" };

describe("routine slots", () => {
  it("fires the slot whose minute it is", () => {
    const now = new Date("2026-11-16T08:00:20Z");
    expect(dueSlot(daily8, new Date("2026-11-15T09:00:00Z"), now)).toBe("2026-11-16T08:00:00.000Z");
  });
  it("does not fire the same slot twice", () => {
    const now = new Date("2026-11-16T08:01:00Z");
    expect(dueSlot(daily8, new Date("2026-11-16T08:00:00.000Z"), now)).toBeNull();
  });
  it("collapses missed runs into the latest one", () => {
    const now = new Date("2026-11-19T10:00:00Z");
    expect(dueSlot(daily8, new Date("2026-11-15T08:00:00Z"), now)).toBe("2026-11-19T08:00:00.000Z");
  });
  it("nothing due before the first occurrence", () => {
    expect(dueSlot(daily8, new Date("2026-11-16T07:00:00Z"), new Date("2026-11-16T07:59:00Z"))).toBeNull();
  });
  it("respects the routine's timezone", () => {
    const ny = { type: "repeating" as const, cron: "0 8 * * *", timezone: "America/New_York" };
    expect(dueSlot(ny, new Date("2026-11-16T00:00:00Z"), new Date("2026-11-16T13:00:30Z"))).toBe("2026-11-16T13:00:00.000Z");
    expect(dueSlot(ny, new Date("2026-11-16T00:00:00Z"), new Date("2026-11-16T12:59:00Z"))).toBeNull();
  });
  it("once triggers fire once when their time has passed", () => {
    const once = { type: "once" as const, at: "2026-11-16T09:30:00Z", timezone: "UTC" };
    expect(dueSlot(once, new Date("2026-11-16T00:00:00Z"), new Date("2026-11-16T09:31:00Z"))).toBe("2026-11-16T09:30:00.000Z");
    expect(dueSlot(once, new Date("2026-11-16T09:30:00Z"), new Date("2026-11-16T09:40:00Z"))).toBeNull();
    expect(dueSlot(once, new Date("2026-11-16T00:00:00Z"), new Date("2026-11-16T09:00:00Z"))).toBeNull();
  });
  it("slotOf truncates to the minute", () => expect(slotOf(new Date("2026-11-16T08:00:59.999Z"))).toBe("2026-11-16T08:00:00.000Z"));
  it("lists the next runs", () => {
    expect(nextRuns(daily8, new Date("2026-11-16T09:00:00Z"), 2).map((d) => d.toISOString())).toEqual([
      "2026-11-17T08:00:00.000Z",
      "2026-11-18T08:00:00.000Z",
    ]);
  });
  it("describes schedules in words", () => {
    expect(scheduleText({ type: "repeating", cron: "0 8 * * 1-5", timezone: "UTC" })).toBe("Weekdays at 8:00 AM");
    expect(scheduleText({ type: "repeating", cron: "30 17 * * 1", timezone: "UTC" })).toBe("Every Monday at 5:30 PM");
    expect(scheduleText(daily8)).toBe("Every day at 8:00 AM");
  });
});

describe("quiet hours", () => {
  const qh = { start: "22:00", end: "07:30" };
  it("wraps past midnight", () => {
    expect(inQuietHours(new Date("2026-11-16T23:00:00Z"), "UTC", qh)).toBe(true);
    expect(inQuietHours(new Date("2026-11-16T03:00:00Z"), "UTC", qh)).toBe(true);
    expect(inQuietHours(new Date("2026-11-16T12:00:00Z"), "UTC", qh)).toBe(false);
  });
  it("holds delivery until the window ends", () => {
    expect(quietEndsAt(new Date("2026-11-16T23:00:00Z"), "UTC", qh).toISOString()).toBe("2026-11-17T07:30:00.000Z");
  });
});
