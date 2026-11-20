import { createHash } from "node:crypto";
import type { ConnectorManifest } from "@innbot/shared";
import type { BridgeOptions, BridgeRequest, BridgeResponse, HttpBridge } from "./types";
import { matchHost } from "./hosts";
import { canonicalJson } from "./validate";

export type BridgeErrorCode =
  | "bad_request"
  | "host_not_allowed"
  | "redirect_not_allowed"
  | "too_many_redirects"
  | "credential_unknown"
  | "credential_host"
  | "credential_missing"
  | "auth_failed"
  | "header_not_allowed"
  | "rate_limited"
  | "paused"
  | "replay_miss"
  | "timeout"
  | "network";

/** Every bridge failure. The message never carries a secret value. */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly retryAfterMs?: number;
  constructor(code: BridgeErrorCode, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export const MAX_REDIRECTS = 5;
export const REDACTED = "[redacted]";
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
/** Headers a tool may never set: the host owns auth and framing. */
const FORBIDDEN_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "x-api-key",
  "forwarded",
  "x-forwarded-for",
]);

// ---------- Rate limiting ----------

export interface RateLimiter {
  take: (key: string, requests: number, perSeconds: number) => Promise<void>;
  /** Pause a package until a time (epoch ms). Calls during a pause fail fast with `paused`. */
  pause?: (key: string, untilMs: number) => void;
  pausedUntil?: (key: string) => number | null;
}

export interface TokenBucketOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Longest a caller waits for a token before failing with `rate_limited`. Default 30s. */
  maxWaitMs?: number;
}

/**
 * In-process token bucket keyed by package name, with a pause per package. One instance is shared by
 * every caller in the process; the server can swap in a Postgres-backed one with the same shape.
 */
export function createTokenBucketLimiter(opts: TokenBucketOptions = {}): Required<RateLimiter> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxWait = opts.maxWaitMs ?? 30_000;
  const buckets = new Map<string, { tokens: number; at: number }>();
  const pauses = new Map<string, number>();

  const pausedUntil = (key: string) => {
    const until = pauses.get(key);
    if (until === undefined) return null;
    if (until <= now()) {
      pauses.delete(key);
      return null;
    }
    return until;
  };

  return {
    pausedUntil,
    pause(key, untilMs) {
      const cur = pauses.get(key) ?? 0;
      if (untilMs > cur) pauses.set(key, untilMs);
    },
    async take(key, requests, perSeconds) {
      const rate = requests / (perSeconds * 1000); // tokens per ms
      for (;;) {
        const until = pausedUntil(key);
        if (until !== null) {
          throw new BridgeError("paused", `The service asked to slow down. This connector is paused for ${Math.ceil((until - now()) / 1000)}s.`, until - now());
        }
        const t = now();
        const b = buckets.get(key) ?? { tokens: requests, at: t };
        b.tokens = Math.min(requests, b.tokens + (t - b.at) * rate);
        b.at = t;
        buckets.set(key, b);
        if (b.tokens >= 1) {
          b.tokens -= 1;
          return;
        }
        const wait = Math.ceil((1 - b.tokens) / rate);
        if (wait > maxWait) {
          throw new BridgeError("rate_limited", `Rate limit reached (${requests} per ${perSeconds}s). Try again in ${Math.ceil(wait / 1000)}s.`, wait);
        }
        await sleep(wait);
      }
    },
  };
}

/** Process-wide default so every bridge for the same package shares one budget. */
export const sharedRateLimiter = createTokenBucketLimiter();

// ---------- Recording ----------

export type Recorder = NonNullable<BridgeOptions["recorder"]>;

/** Key for record/replay: method, URL, tool-set headers, body, credential name and account. No secret values. */
export function requestKey(req: BridgeRequest): string {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = v;
  const body = canonicalJson({
    method: (req.method ?? "GET").toUpperCase(),
    url: new URL(req.url).toString(),
    headers,
    body: req.body ?? null,
    credential: req.credential || null,
    account: req.account ?? null,
  });
  return createHash("sha256").update(body).digest("hex");
}

/** A fixture: the request a tool made and the (already redacted) response it got. */
export interface Recording {
  request: BridgeRequest;
  response: BridgeResponse;
}

/** In-memory recorder, optionally seeded from fixtures. `entries()` dumps what was recorded. */
export function memoryRecorder(mode: Recorder["mode"], fixtures: Recording[] = []): Recorder & { entries: () => Recording[] } {
  const byKey = new Map<string, Recording>();
  for (const f of fixtures) byKey.set(requestKey(f.request), f);
  return {
    mode,
    async get(key) {
      return byKey.get(key)?.response ?? null;
    },
    async put(key, res) {
      const prev = byKey.get(key);
      byKey.set(key, { request: prev?.request ?? pendingRequests.get(key) ?? { method: "GET", url: "about:blank" }, response: res });
    },
    entries: () => [...byKey.values()],
  };
}
// Lets memoryRecorder keep the request alongside the response it records.
const pendingRequests = new Map<string, BridgeRequest>();

// ---------- Redaction ----------

function secretVariants(value: string): string[] {
  const out = new Set<string>([value]);
  try {
    out.add(encodeURIComponent(value));
  } catch {
    /* lone surrogate */
  }
  out.add(Buffer.from(value, "utf8").toString("base64"));
  return [...out].filter((v) => v.length >= 4);
}

/** A masked key a service echoes back, like `ck_**3pNe` or `sk-••••abcd`. */
// Needs a key-like prefix right before the mask, so markdown like **bold** is left alone.
const MASKED_KEY = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{2,16}(?:\*{2,}|•{2,})[A-Za-z0-9_-]{2,8}(?![A-Za-z0-9_*-])/g;

/**
 * Removes secret values, and the parts of them services echo back ("Invalid API key: ck_**3pNe"):
 * masked keys, and a secret's last 4 or first 8 characters standing on their own.
 */
export function redact(text: string, secrets: Iterable<string>): string {
  let out = text;
  const values = [...secrets];
  const all = values.flatMap(secretVariants).sort((a, b) => b.length - a.length);
  for (const s of all) if (out.includes(s)) out = out.split(s).join(REDACTED);
  out = out.replace(MASKED_KEY, REDACTED);
  for (const v of values) {
    if (v.length < 12) continue;
    for (const part of [v.slice(-4), v.slice(0, 8)]) {
      if (!/^[A-Za-z0-9_-]+$/.test(part)) continue;
      out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${part.replace(/-/g, "\\-")}(?![A-Za-z0-9_-])`, "g"), REDACTED);
    }
  }
  return out;
}

// ---------- OAuth client credentials ----------

export interface OAuthToken {
  token: string;
  expiresAt: number;
}
/** Tokens keyed by package, token URL and client. Holds in-flight fetches too, so callers share one. */
export type OAuthTokenCache = Map<string, Promise<OAuthToken>>;
export const createOAuthTokenCache = (): OAuthTokenCache => new Map();
/** Process-wide default: bridges are made per call, so the token outlives any one bridge. */
export const sharedOAuthTokenCache = createOAuthTokenCache();
/** Refetch this long before the token's stated expiry. */
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

// ---------- The bridge ----------

function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 3600) * 1000;
  const at = Date.parse(value);
  if (!Number.isNaN(at)) return Math.max(0, Math.min(at - nowMs, 3_600_000));
  return null;
}

async function readCapped(res: Response, cap: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > cap) {
      chunks.push(value.subarray(0, cap - size));
      size = cap;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(buf), truncated };
}

export interface CreateBridgeExtras {
  /** Called once per network call (not replays), after the response. For logs and the ledger. */
  onCall?: (info: { method: string; url: string; status: number; replayed: boolean; credential: string | null; durationMs: number }) => void;
  /** Time source, for tests. */
  now?: () => number;
  /** Default pause when a 429 has no Retry-After. Default 30s. */
  default429PauseMs?: number;
  /** Where client-credentials tokens are cached. Default: one cache per process. */
  tokenCache?: OAuthTokenCache;
}

/**
 * Host-side egress for one package. Every request and every redirect hop is checked against
 * manifest.hosts; credentials are attached here and never reach the tool; secret values are removed
 * from bodies, headers and errors; the package shares one rate budget; a 429 or Retry-After pauses it.
 */
export function createHttpBridge(options: BridgeOptions & CreateBridgeExtras): HttpBridge {
  const manifest: ConnectorManifest = options.manifest;
  const doFetch = options.fetchImpl ?? fetch;
  const limiter: RateLimiter = options.rateLimiter ?? sharedRateLimiter;
  const now = options.now ?? Date.now;
  const knownSecrets = new Set<string>();
  const credByName = new Map(manifest.credentials.map((c) => [c.name, c]));
  // Header names any credential attaches to are host-owned too.
  const credHeaders = new Set(
    manifest.credentials.flatMap((c) => (c.attach.type === "header" ? [c.attach.header.toLowerCase()] : [])),
  );
  const queryParams = new Set(manifest.credentials.flatMap((c) => (c.attach.type === "query" ? [c.attach.param] : [])));

  const fail = (code: BridgeErrorCode, message: string, retryAfterMs?: number): never => {
    throw new BridgeError(code, redact(message, knownSecrets), retryAfterMs);
  };
  const tokenCache = options.tokenCache ?? sharedOAuthTokenCache;

  type OAuthAttach = Extract<ConnectorManifest["credentials"][number]["attach"], { type: "oauth" }>;

  /** POST to the token URL with basic auth. The response body never leaves this function. */
  const fetchClientToken = async (a: OAuthAttach, tokenUrl: URL, basic: string, userAgent: string): Promise<OAuthToken> => {
    const form = new URLSearchParams({ grant_type: "client_credentials" });
    if (a.scopes.length) form.set("scope", a.scopes.join(" "));
    let res: Response;
    try {
      res = await doFetch(tokenUrl, {
        method: "POST",
        headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", "user-agent": userAgent, accept: "application/json" },
        body: form.toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(manifest.limits.timeoutMs),
      });
    } catch (e) {
      const err = e as Error;
      if (err?.name === "TimeoutError" || err?.name === "AbortError") return fail("timeout", `Token request to ${tokenUrl.host} timed out.`);
      return fail("network", `Token request to ${tokenUrl.host} failed: ${String(err?.message ?? err)}`);
    }
    const text = (await readCapped(res, 64_000).catch(() => ({ text: "" }))).text;
    if (res.status !== 200) {
      return fail("auth_failed", `Token request to ${tokenUrl.host} failed with HTTP ${res.status}. Check the client id and secret.`);
    }
    let data: { access_token?: unknown; expires_in?: unknown };
    try {
      data = JSON.parse(text);
    } catch {
      return fail("auth_failed", `Token response from ${tokenUrl.host} was not JSON.`);
    }
    if (typeof data.access_token !== "string" || !data.access_token) {
      return fail("auth_failed", `Token response from ${tokenUrl.host} had no access token.`);
    }
    const ttl = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in * 1000 : 3_600_000;
    return { token: data.access_token, expiresAt: now() + Math.max(0, ttl - TOKEN_EXPIRY_MARGIN_MS) };
  };

  /** A valid app-only token: cached until it expires, fetched once for concurrent callers. */
  const clientCredentialsToken = async (credName: string, a: OAuthAttach, account: string | undefined, userAgent: string) => {
    if (!a.clientIdSecret || !a.clientSecretSecret) {
      return fail("credential_unknown", `Credential ${credName} needs clientIdSecret and clientSecretSecret.`);
    }
    const id = await options.getSecret(a.clientIdSecret, account);
    const secretValue = await options.getSecret(a.clientSecretSecret, account);
    if (!id || !secretValue) {
      return fail("credential_missing", `Set ${a.clientIdSecret} and ${a.clientSecretSecret}${account ? ` for account ${account}` : ""} to use ${credName}.`);
    }
    const basic = Buffer.from(`${id}:${secretValue}`).toString("base64");
    knownSecrets.add(id);
    knownSecrets.add(secretValue);
    knownSecrets.add(basic);
    let tokenUrl: URL;
    try {
      tokenUrl = new URL(a.tokenUrl);
    } catch {
      return fail("bad_request", `Credential ${credName} has an invalid token URL.`);
    }
    if (tokenUrl.protocol !== "https:" || !matchHost(tokenUrl, manifest.hosts)) {
      return fail("credential_host", `Token URL for ${credName} must be https on one of this connector's hosts.`);
    }
    const key = createHash("sha256").update(canonicalJson([manifest.name, tokenUrl.toString(), a.scopes, id, secretValue])).digest("hex");
    const cached = tokenCache.get(key);
    if (cached) {
      const t = await cached.catch(() => null);
      if (t && t.expiresAt > now()) return { token: t.token, key };
      if (tokenCache.get(key) === cached) tokenCache.delete(key);
    }
    const p = fetchClientToken(a, tokenUrl, basic, userAgent);
    tokenCache.set(key, p);
    p.catch(() => {
      if (tokenCache.get(key) === p) tokenCache.delete(key);
    });
    return { token: (await p).token, key };
  };

  return async function bridge(req: BridgeRequest): Promise<BridgeResponse> {
    // ---- Shape checks
    const method = String(req?.method ?? "GET").toUpperCase();
    if (!METHODS.has(method)) fail("bad_request", `Method ${method} is not supported.`);
    if (typeof req.url !== "string" || req.url.length > 8192) fail("bad_request", "Request needs a url.");
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return fail("bad_request", `"${String(req.url).slice(0, 200)}" is not a valid URL.`);
    }
    if (req.body !== undefined && req.body !== null && typeof req.body !== "string") fail("bad_request", "Request body must be a string.");
    const toolHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      const lk = k.toLowerCase();
      if (FORBIDDEN_HEADERS.has(lk) || credHeaders.has(lk)) {
        fail("header_not_allowed", `Tools cannot set the ${k} header. Name a credential and the host attaches it.`);
      }
      if (typeof v !== "string" || /[\r\n]/.test(v) || /[\r\n:]/.test(k)) fail("bad_request", `Header ${k} is not valid.`);
      toolHeaders[lk] = v;
    }
    for (const p of queryParams) {
      if (url.searchParams.has(p)) fail("bad_request", `Tools cannot set the ${p} query parameter. The host attaches it.`);
    }

    const matched = matchHost(url, manifest.hosts);
    if (!matched) {
      fail("host_not_allowed", `${url.protocol === "https:" ? url.host : url.protocol + "//" + url.host} is not one of this connector's hosts (${manifest.hosts.join(", ")}).`);
    }

    // ---- Credential lookup (by name; the value stays here)
    // A connector with one credential uses it on that credential's hosts unless the tool says
    // `credential = false`: agent-written tools often forget to name it, and the approved manifest
    // already says where it may go.
    const sole = manifest.credentials.length === 1 ? manifest.credentials[0] : undefined;
    const implicit = req.credential === undefined && sole && matchHost(url, sole.hosts ?? manifest.hosts) ? sole : undefined;
    const cred = typeof req.credential === "string" ? credByName.get(req.credential) : implicit;
    if (typeof req.credential === "string" && !cred) fail("credential_unknown", `Credential ${req.credential} is not declared by this connector.`);
    const credHosts = cred?.hosts ?? manifest.hosts;
    if (cred && !matchHost(url, credHosts)) fail("credential_host", `Credential ${cred.name} is not sent to ${url.host}.`);

    // ---- Replay
    // Keyed by the credential actually sent, so a reply recorded without one is never replayed for one.
    const key = requestKey({ ...req, credential: cred?.name ?? req.credential, method: method as BridgeRequest["method"] });
    const rec = options.recorder;
    if (rec && rec.mode !== "off") {
      const hit = await rec.get(key);
      if (hit) return { ...hit, replayed: true };
      if (rec.mode === "replay") fail("replay_miss", `No recording for ${method} ${url.host}${url.pathname}. Run it once with the network to record it.`);
    }

    let secret: string | null = null;
    let tokenKey: string | null = null;
    if (cred && cred.attach.type === "oauth" && cred.attach.grant === "client_credentials") {
      const t = await clientCredentialsToken(cred.name, cred.attach, req.account, toolHeaders["user-agent"] ?? "innbot-connector/1");
      secret = t.token;
      tokenKey = t.key;
      knownSecrets.add(secret);
    } else if (cred && cred.attach.type === "oauth") {
      // User sign-in: the host's token (refreshed there), else a token stored by hand (older connectors).
      secret = (await options.getUserToken?.(cred.name, req.account)) ?? (await options.getSecret(cred.name, req.account));
      if (!secret) fail("credential_missing", `Not signed in for ${cred.name}${req.account ? ` (account ${req.account})` : ""}. Use connector_sign_in to have the user sign in.`);
      knownSecrets.add(secret!);
    } else if (cred) {
      secret = await options.getSecret(cred.name, req.account);
      if (!secret) fail("credential_missing", `Credential ${cred.name} is not set${req.account ? ` for account ${req.account}` : ""}.`);
      knownSecrets.add(secret!);
      if (cred.attach.type === "basic") knownSecrets.add(Buffer.from(secret!).toString("base64"));
    }

    // ---- Rate limit (package-wide, shared)
    await limiter.take(manifest.name, manifest.rateLimit.requests, manifest.rateLimit.perSeconds);

    const started = now();
    const signal = AbortSignal.timeout(manifest.limits.timeoutMs);
    let curUrl = url;
    let curMethod = method;
    let curBody: string | undefined = req.body ?? undefined;
    let res: Response | undefined;

    const attach = (target: URL): { url: URL; headers: Record<string, string> } => {
      const u = new URL(target);
      const h: Record<string, string> = { ...toolHeaders };
      if (curBody !== undefined && !h["content-type"]) h["content-type"] = "application/json";
      if (!h["user-agent"]) h["user-agent"] = "innbot-connector/1";
      // Only attach to hosts the credential may go to; a redirect elsewhere loses it.
      if (cred && secret && matchHost(u, credHosts)) {
        const a = cred.attach;
        switch (a.type) {
          case "header":
            h[a.header.toLowerCase()] = (a.prefix ?? "") + secret;
            break;
          case "bearer":
          case "oauth": // The access token: fetched above (client_credentials) or the stored secret.
            h["authorization"] = `Bearer ${secret}`;
            break;
          case "query":
            u.searchParams.set(a.param, secret);
            break;
          case "basic":
            h["authorization"] = `Basic ${Buffer.from(secret).toString("base64")}`;
            break;
        }
      }
      return { url: u, headers: h };
    };

    try {
      for (let hop = 0; ; hop++) {
        const { url: sendUrl, headers } = attach(curUrl);
        res = await doFetch(sendUrl, { method: curMethod, headers, body: curBody, redirect: "manual", signal });
        const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (!loc) break;
        await res.body?.cancel().catch(() => {});
        if (hop + 1 > MAX_REDIRECTS) fail("too_many_redirects", `More than ${MAX_REDIRECTS} redirects from ${url.host}.`);
        let next: URL;
        try {
          next = new URL(loc, curUrl);
        } catch {
          return fail("redirect_not_allowed", "Redirect to an invalid URL.");
        }
        // Strip any credential the server echoed into the Location before it can show up in an error.
        for (const p of queryParams) next.searchParams.delete(p);
        if (!matchHost(next, manifest.hosts)) {
          fail("redirect_not_allowed", `Redirect to ${next.protocol === "https:" ? next.host : next.protocol + "//" + next.host} is not one of this connector's hosts.`);
        }
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && curMethod === "POST")) {
          curMethod = "GET";
          curBody = undefined;
        }
        curUrl = next;
      }
    } catch (e) {
      if (e instanceof BridgeError) throw e;
      const err = e as Error;
      if (err?.name === "TimeoutError" || err?.name === "AbortError") fail("timeout", `Request to ${url.host} timed out after ${manifest.limits.timeoutMs / 1000}s.`);
      fail("network", `Request to ${url.host} failed: ${String(err?.message ?? err)}`);
    }

    const response = res!;
    // A rejected app-only token: drop it so the next call fetches a fresh one.
    if (tokenKey && response.status === 401) tokenCache.delete(tokenKey);
    const retryAfter = parseRetryAfter(response.headers.get("retry-after"), now());
    if (response.status === 429 || retryAfter !== null) {
      const ms = retryAfter ?? options.default429PauseMs ?? 30_000;
      if (ms > 0) limiter.pause?.(manifest.name, now() + ms);
    }

    let body: { text: string; truncated: boolean };
    try {
      body = await readCapped(response, manifest.limits.maxResponseBytes);
    } catch (e) {
      const err = e as Error;
      if (err?.name === "TimeoutError" || err?.name === "AbortError") return fail("timeout", `Reading the response from ${url.host} timed out.`);
      return fail("network", `Reading the response from ${url.host} failed: ${String(err?.message ?? err)}`);
    }

    const headers: Record<string, string> = {};
    response.headers.forEach((v, k) => {
      if (k === "set-cookie") return; // cookies stay out of tools
      headers[k] = redact(v, knownSecrets);
    });
    const out: BridgeResponse = {
      status: response.status,
      headers,
      body: redact(body.text, knownSecrets),
      truncated: body.truncated,
    };

    options.onCall?.({ method, url: `${url.origin}${url.pathname}`, status: out.status, replayed: false, credential: cred?.name ?? null, durationMs: now() - started });

    // Only successes are recorded: a replayed 401 or 404 would keep failing after the cause is fixed.
    if (rec && rec.mode === "record" && out.status < 400) {
      pendingRequests.set(key, { ...req, method: method as BridgeRequest["method"] });
      await rec.put(key, out);
      pendingRequests.delete(key);
    }
    return { ...out, replayed: false };
  };
}
