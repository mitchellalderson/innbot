// One egress guard for every fetch an agent can point somewhere (web reading, URL waits, routine
// gates): http(s) only, no private, loopback, link-local or reserved addresses, checked after DNS and
// again on every redirect hop. The host enforces this, never the model.
// Limits: the name is resolved again by fetch itself, so a rebinding DNS server can still race it.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_REDIRECTS = 5;

const v4Private = (ip: string): boolean => {
  const [a, b] = ip.split(".").map(Number) as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
};

/** True for any address an agent must not reach. */
export const isPrivateAddress = (ip: string): boolean => {
  const kind = isIP(ip);
  if (kind === 4) return v4Private(ip);
  if (kind !== 6) return true;
  const low = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = low.match(/^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return v4Private(mapped[1]!);
  if (/^::ffff:[0-9a-f]+:[0-9a-f]+$/.test(low)) return true; // mapped, hex form
  return low === "::" || low === "::1" || /^f[cd]/.test(low) || /^fe[89ab]/.test(low) || /^ff/.test(low) || low.startsWith("64:ff9b:");
};

export class EgressError extends Error {}

const allowPrivate = () => process.env.ALLOW_PRIVATE_EGRESS === "1";

/** Throws unless the URL is http(s) and every address its host resolves to is public. */
export const checkUrl = async (raw: string | URL): Promise<URL> => {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new EgressError("Only http and https addresses can be read.");
  if (allowPrivate()) return u;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addrs.length === 0) throw new EgressError(`Couldn't find ${u.hostname}.`);
  if (addrs.some(isPrivateAddress)) throw new EgressError("Private addresses can't be read.");
  return u;
};

/** fetch() with the guard on the address and on every redirect hop. */
export const safeFetch = async (raw: string | URL, init: RequestInit = {}): Promise<Response> => {
  let url = await checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, { ...init, redirect: "manual" });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) return res;
    if (hop >= MAX_REDIRECTS) throw new EgressError("Too many redirects.");
    url = await checkUrl(new URL(loc, url));
  }
};
