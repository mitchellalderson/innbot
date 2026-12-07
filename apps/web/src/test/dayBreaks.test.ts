import { afterEach, describe, expect, it, vi } from "vitest";
import { dayBreaks } from "../lib/format";

afterEach(() => vi.useRealTimers());

describe("day dividers in the chat", () => {
  it("labels the first item of each local day, and nothing else", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 7, 15, 0)); // Mon 7 Dec, 3 PM local
    const at = (d: number, h: number) => new Date(2026, 11, d, h, 0).toISOString();
    const out = dayBreaks([at(5, 9), at(5, 18), null, at(6, 8), at(7, 8), at(7, 9)]);
    expect(out[0]).toMatch(/Saturday/);
    expect(out.slice(1, 3)).toEqual([null, null]); // same day, and an untimed item stays with it
    expect(out[3]).toBe("Yesterday");
    expect(out[4]).toBe("Today");
    expect(out[5]).toBeNull();
  });
});
