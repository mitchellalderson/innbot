import { describe, expect, it } from "vitest";
import { sha256 } from "../src/lib/crypto";
import { openWebhookSecret, rateLimiter, sealWebhookSecret, signBody, verifyHook } from "../src/lib/webhooks";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const ts = String(NOW / 1000);
const row = { orgId: "ws_local", ownerUserId: "usr_local", id: "rtn_1" };

describe("webhook deliveries", () => {
  const secret = "s3cret";
  const stored = sealWebhookSecret(secret, row);
  const plain = openWebhookSecret(stored, row);

  it("keeps the secret sealed to its routine", () => {
    expect(plain).toBe(secret);
    expect(openWebhookSecret(stored, { ...row, id: "rtn_2" })).toBeNull();
  });
  it("accepts a good signature and refuses a bad or stale one", () => {
    const body = '{"a":1}';
    expect(verifyHook({ signature: signBody(secret, ts, body), timestamp: ts }, body, stored, plain, NOW).ok).toBe(true);
    expect(verifyHook({ signature: signBody(secret, ts, body), timestamp: ts }, '{"a":2}', stored, plain, NOW)).toMatchObject({ ok: false, status: 403 });
    const old = String(NOW / 1000 - 600);
    expect(verifyHook({ signature: signBody(secret, old, body), timestamp: old }, body, stored, plain, NOW)).toMatchObject({ ok: false, status: 401 });
    expect(verifyHook({}, body, stored, plain, NOW)).toMatchObject({ ok: false, status: 401 });
  });
  it("gives a replay the same delivery key, and takes the secret header (legacy hashes too)", () => {
    const a = verifyHook({ secret, delivery: "evt_1" }, "x", stored, plain, NOW);
    const b = verifyHook({ secret, delivery: "evt_1" }, "y", stored, plain, NOW + 1000);
    expect(a.ok && b.ok && a.deliveryKey === b.deliveryKey).toBe(true);
    expect(verifyHook({ secret }, "x", sha256(secret), null, NOW).ok).toBe(true);
    expect(verifyHook({ secret: "nope" }, "x", stored, plain, NOW)).toMatchObject({ ok: false, status: 403 });
  });
  it("rate-limits per key per minute", () => {
    const allow = rateLimiter(2);
    expect([allow("k", NOW), allow("k", NOW), allow("k", NOW), allow("other", NOW), allow("k", NOW + 60_000)]).toEqual([true, true, false, true, true]);
  });
});
