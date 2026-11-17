import { describe, expect, it } from "vitest";
import { autoCutReason, formatCarryOver, lastTwoExchanges } from "../src/services/sessions";

describe("new topic carry-over", () => {
  it("keeps the last two exchanges", () => {
    const posts = ["user", "agent", "user", "agent", "agent", "user", "agent"].map((kind, i) => ({ kind, i }));
    expect(lastTwoExchanges(posts).map((p) => p.i)).toEqual([2, 3, 4, 5, 6]);
  });
  it("formats summary, open items and exchanges", () => {
    const text = formatCarryOver("We picked HN as the main source.", ["Draft messaging"], [{ who: "User", text: "thanks" }]);
    expect(text).toBe("We picked HN as the main source.\n\nStill open:\n- Draft messaging\n\nLast exchanges:\nUser: thanks");
  });
});

describe("session auto-cuts", () => {
  const at = (iso: string) => new Date(iso);
  it("cuts after the idle spell, and at a new day after some quiet", () => {
    expect(autoCutReason(at("2026-11-16T09:00:00Z"), at("2026-11-16T14:59:00Z"), "UTC", 6)).toBeNull();
    expect(autoCutReason(at("2026-11-16T09:00:00Z"), at("2026-11-16T15:00:00Z"), "UTC", 6)).toBe("idle");
    expect(autoCutReason(at("2026-11-16T21:00:00Z"), at("2026-11-17T08:00:00Z"), "UTC", 6)).toBe("new_day");
    expect(autoCutReason(at("2026-11-16T22:00:00Z"), at("2026-11-17T00:30:00Z"), "UTC", 6)).toBe("new_day");
  });
  it("doesn't split a chat across midnight, and uses the user's timezone", () => {
    expect(autoCutReason(at("2026-11-16T23:50:00Z"), at("2026-11-17T00:10:00Z"), "UTC", 6)).toBeNull();
    // 23:00 → 01:00 UTC is the same day (afternoon) in Los Angeles.
    expect(autoCutReason(at("2026-11-16T23:00:00Z"), at("2026-11-17T01:00:00Z"), "America/Los_Angeles", 6)).toBeNull();
    expect(autoCutReason(null, new Date(), "UTC", 6)).toBeNull();
  });
});
