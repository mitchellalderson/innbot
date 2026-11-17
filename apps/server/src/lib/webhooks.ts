// Webhook routines (spec §4.2): user-created only, signed or secret-protected, rate-limited, replays
// ignored. Pure checks live here so they can be tested without a server.
//
// A caller proves itself one of two ways:
//   1. Signed (preferred): `x-innbot-timestamp: <unix seconds>` and
//      `x-innbot-signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>`.
//   2. Secret: `x-innbot-secret: <secret>` (never in the query string, where it would end up in logs).
// Either way a timestamp outside the window is refused when given, and each delivery has an
// idempotency key (`x-innbot-delivery`, else derived from the timestamp and body) that the
// routine-fire function's idempotency (24h) turns into a no-op the second time.
import { createHmac, timingSafeEqual } from "node:crypto";
import { decrypt, encrypt, sha256, type SecretScope } from "./crypto";

export const REPLAY_WINDOW_S = 5 * 60;
export const MAX_BODY_BYTES = 64 * 1024;
export const RATE = { perMinute: 30 };

const ENC = "enc:";

/** The webhook secret, stored encrypted on the routine row (bound to the routine) so signatures can be checked. */
const scopeFor = (r: { orgId: string; ownerUserId: string; id: string }): SecretScope => ({ orgId: r.orgId, scope: "user", ownerUserId: r.ownerUserId, name: `webhook:${r.id}` });
export const sealWebhookSecret = (secret: string, r: { orgId: string; ownerUserId: string; id: string }) => `${ENC}${encrypt(secret, scopeFor(r))}`;

/** The plain secret, or null for a legacy row that kept only a hash (those accept the secret header only). */
export const openWebhookSecret = (stored: string, r: { orgId: string; ownerUserId: string; id: string }): string | null => {
  if (!stored.startsWith(ENC)) return null;
  try {
    return decrypt(stored.slice(ENC.length), scopeFor(r));
  } catch {
    return null;
  }
};

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const signBody = (secret: string, timestamp: string, body: string) => `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

export type HookVerdict = { ok: true; deliveryKey: string } | { ok: false; status: 401 | 403; message: string };

/**
 * Checks a delivery against the stored secret. `stored` is the routine's sealed secret (or a legacy
 * sha256 hash); `plain` its opened value when it could be opened.
 */
export const verifyHook = (
  h: { signature?: string; timestamp?: string; secret?: string; delivery?: string },
  body: string,
  stored: string,
  plain: string | null,
  nowMs: number,
): HookVerdict => {
  if (h.timestamp !== undefined) {
    const ts = Number(h.timestamp);
    if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > REPLAY_WINDOW_S) return { ok: false, status: 401, message: "Timestamp is missing or too old." };
  }
  if (h.signature) {
    if (!plain) return { ok: false, status: 403, message: "This webhook takes the secret header, not a signature." };
    if (h.timestamp === undefined) return { ok: false, status: 401, message: "Signed requests need x-innbot-timestamp." };
    if (!same(signBody(plain, h.timestamp, body), h.signature.trim())) return { ok: false, status: 403, message: "Bad signature." };
  } else if (h.secret) {
    const ok = plain ? same(sha256(h.secret), sha256(plain)) : same(sha256(h.secret), stored);
    if (!ok) return { ok: false, status: 403, message: "Bad secret." };
  } else {
    return { ok: false, status: 401, message: "Sign the request or send the secret header." };
  }
  const deliveryKey = h.delivery?.trim()
    ? sha256(`d:${h.delivery.trim()}`).slice(0, 32)
    : sha256(`b:${h.timestamp ?? Math.floor(nowMs / 60_000)}.${body}`).slice(0, 32);
  return { ok: true, deliveryKey };
};

/** A fixed-window limiter per key. Process-local: a burst across several servers gets each server's share. */
export const rateLimiter = (perMinute: number) => {
  const windows = new Map<string, { start: number; n: number }>();
  return (key: string, nowMs: number): boolean => {
    const w = windows.get(key);
    if (!w || nowMs - w.start >= 60_000) {
      if (windows.size > 10_000) windows.clear();
      windows.set(key, { start: nowMs, n: 1 });
      return true;
    }
    if (w.n >= perMinute) return false;
    w.n++;
    return true;
  };
};
