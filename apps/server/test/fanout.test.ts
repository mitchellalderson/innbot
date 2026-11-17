import { describe, expect, it } from "vitest";
import { FANOUT_BUDGET, REPORT_CAP, reportShare } from "../src/inngest/tools/team";

describe("fan-out report budget", () => {
  it("never floods the caller: all reports together stay within the budget", () => {
    for (const n of [1, 2, 3, 4, 12]) expect(reportShare(n) * n).toBeLessThanOrEqual(Math.max(FANOUT_BUDGET, REPORT_CAP));
  });
  it("a single report keeps the full per-report cap", () => {
    expect(reportShare(1)).toBe(REPORT_CAP);
    expect(reportShare(12)).toBe(2000);
  });
});
