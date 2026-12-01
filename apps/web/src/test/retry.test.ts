import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/api";
import { retryTransient } from "../lib/retry";

const noWait = async () => {};

describe("retrying a send through a deploy", () => {
  it("retries gateway errors and dropped connections, then succeeds", async () => {
    const errors = [new ApiError(502, "unavailable", "restarting"), new TypeError("Failed to fetch")];
    let calls = 0;
    const out = await retryTransient(async () => {
      calls++;
      const e = errors.shift();
      if (e) throw e;
      return "sent";
    }, { sleep: noWait });
    expect(out).toBe("sent");
    expect(calls).toBe(3);
  });

  it("doesn't retry a real refusal, and gives up after its budget", async () => {
    let calls = 0;
    await expect(retryTransient(async () => { calls++; throw new ApiError(400, "bad_request", "no"); }, { sleep: noWait })).rejects.toThrow("no");
    expect(calls).toBe(1);
    calls = 0;
    await expect(retryTransient(async () => { calls++; throw new ApiError(503, "unavailable", "down"); }, { sleep: noWait, budgetMs: 2500 })).rejects.toThrow("down");
    expect(calls).toBe(2); // waits 1s; another 2s would pass the 2.5s budget
  });
});
