import { describe, expect, it } from "vitest";
import { formatCarryOver, lastTwoExchanges } from "../src/services/sessions";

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
