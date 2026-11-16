import { describe, expect, it } from "vitest";
import { BridgeError, createHttpBridge, createTokenBucketLimiter, memoryRecorder, requestKey, REDACTED } from "../src/index";
import { fakeFetch, manifest, ok } from "./helpers";

const SECRET = "s3cr3t-value-123456";

function setup(over: Parameters<typeof manifest>[0] = {}, routes: Parameters<typeof fakeFetch>[0] = {}, extra: Partial<Parameters<typeof createHttpBridge>[0]> = {}) {
  const f = fakeFetch(routes);
  const m = manifest(over);
  const bridge = createHttpBridge({
    manifest: m,
    getSecret: async (name) => (name === "MISSING" ? null : SECRET),
    rateLimiter: createTokenBucketLimiter(),
    fetchImpl: f.impl,
    ...extra,
  });
  return { bridge, calls: f.calls, m };
}

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(BridgeError);
  expect((err as BridgeError).code).toBe(code);
  return err as BridgeError;
}

describe("egress checks", () => {
  it("allows declared hosts and refuses undeclared ones without touching the network", async () => {
    const { bridge, calls } = setup({}, { "https://api.example.org/": () => ok({ hi: 1 }) });
    const res = await bridge({ method: "GET", url: "https://api.example.org/" });
    expect(res.status).toBe(200);
    await rejects(bridge({ method: "GET", url: "https://evil.example.net/steal" }), "host_not_allowed");
    await rejects(bridge({ method: "GET", url: "http://api.example.org/" }), "host_not_allowed");
    await rejects(bridge({ method: "GET", url: "https://api.example.org.evil.net/" }), "host_not_allowed");
    expect(calls).toHaveLength(1);
  });

  it("enforces path prefixes", async () => {
    const { bridge } = setup({ hosts: ["api.example.org/v2"] }, { "https://api.example.org/v2/x": () => ok("{}") });
    expect((await bridge({ method: "GET", url: "https://api.example.org/v2/x" })).status).toBe(200);
    await rejects(bridge({ method: "GET", url: "https://api.example.org/admin" }), "host_not_allowed");
  });

  it("follows redirects on declared hosts and refuses a redirect to an undeclared one", async () => {
    const { bridge, calls } = setup({ hosts: ["api.example.org", "cdn.example.org"] }, {
      "https://api.example.org/a": () => new Response(null, { status: 302, headers: { location: "https://cdn.example.org/b" } }),
      "https://cdn.example.org/b": () => ok({ done: true }),
      "https://api.example.org/out": () => new Response(null, { status: 301, headers: { location: "https://evil.example.net/x" } }),
    });
    const res = await bridge({ method: "GET", url: "https://api.example.org/a" });
    expect(JSON.parse(res.body)).toEqual({ done: true });
    await rejects(bridge({ method: "GET", url: "https://api.example.org/out" }), "redirect_not_allowed");
    expect(calls.map((c) => c.url)).not.toContain("https://evil.example.net/x");
  });

  it("stops after five redirects", async () => {
    let n = 0;
    const { bridge, calls } = setup({}, { "https://api.example.org/loop": () => new Response(null, { status: 302, headers: { location: `/loop?n=${++n}` } }) });
    await rejects(bridge({ method: "GET", url: "https://api.example.org/loop" }), "too_many_redirects");
    expect(calls).toHaveLength(6);
  });

  it("does not carry a credential to a redirect host outside the credential's hosts", async () => {
    const { bridge, calls } = setup(
      { hosts: ["api.example.org", "cdn.example.org"], credentials: [{ name: "TOKEN", attach: { type: "bearer" }, hosts: ["api.example.org"] }] },
      {
        "https://api.example.org/a": () => new Response(null, { status: 302, headers: { location: "https://cdn.example.org/b" } }),
        "https://cdn.example.org/b": () => ok("{}"),
      },
    );
    await bridge({ method: "GET", url: "https://api.example.org/a", credential: "TOKEN" });
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(calls[1]!.headers.authorization).toBeUndefined();
  });

  it("refuses tool-set auth headers and undeclared credentials", async () => {
    const { bridge } = setup({ credentials: [{ name: "TOKEN", attach: { type: "header", header: "X-Api-Key-Custom" } }] });
    await rejects(bridge({ method: "GET", url: "https://api.example.org/", headers: { Authorization: "Bearer x" } }), "header_not_allowed");
    await rejects(bridge({ method: "GET", url: "https://api.example.org/", headers: { "x-api-key-custom": "x" } }), "header_not_allowed");
    await rejects(bridge({ method: "GET", url: "https://api.example.org/", credential: "OTHER" }), "credential_unknown");
  });

  it("caps response size", async () => {
    const { bridge } = setup({ limits: { timeoutMs: 5000, memoryMb: 32, maxResponseBytes: 10 } }, { "https://api.example.org/big": () => ok("x".repeat(1000)) });
    const res = await bridge({ method: "GET", url: "https://api.example.org/big" });
    expect(res.body).toHaveLength(10);
    expect(res.truncated).toBe(true);
  });
});

describe("credentials", () => {
  const routes = { "https://api.example.org/": (c: any) => ok({ echo: c.headers, url: c.url }, { "x-echo": c.headers.authorization ?? c.url }) };

  it.each([
    [{ type: "bearer" as const }, (c: any) => c.headers.authorization === `Bearer ${SECRET}`],
    [{ type: "header" as const, header: "X-Api-Token", prefix: "Token " }, (c: any) => c.headers["x-api-token"] === `Token ${SECRET}`],
    [{ type: "query" as const, param: "api_key" }, (c: any) => new URL(c.url).searchParams.get("api_key") === SECRET],
    [{ type: "basic" as const }, (c: any) => c.headers.authorization === `Basic ${Buffer.from(SECRET).toString("base64")}`],
    [{ type: "oauth" as const, scopes: ["read"], authorizeUrl: "https://example.org/a", tokenUrl: "https://example.org/t" }, (c: any) => c.headers.authorization === `Bearer ${SECRET}`],
  ])("attaches %o and redacts it from body and headers", async (attach, check) => {
    const { bridge, calls } = setup({ credentials: [{ name: "TOKEN", attach }] }, routes);
    const res = await bridge({ method: "GET", url: "https://api.example.org/", credential: "TOKEN" });
    expect(check(calls[0])).toBe(true);
    const all = JSON.stringify(res);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(Buffer.from(SECRET).toString("base64"));
    expect(all).toContain(REDACTED);
  });

  it("redacts secrets from errors", async () => {
    const f = async () => {
      throw new Error(`connect failed for token ${SECRET}`);
    };
    const { bridge } = setup({ credentials: [{ name: "TOKEN", attach: { type: "bearer" } }] }, {}, { fetchImpl: f as any });
    const err = await rejects(bridge({ method: "GET", url: "https://api.example.org/", credential: "TOKEN" }), "network");
    expect(err.message).not.toContain(SECRET);
    expect(err.message).toContain(REDACTED);
  });

  it("fails clearly when a credential is not set", async () => {
    const { bridge, calls } = setup({ credentials: [{ name: "MISSING", attach: { type: "bearer" } }] });
    const err = await rejects(bridge({ method: "GET", url: "https://api.example.org/", credential: "MISSING" }), "credential_missing");
    expect(err.message).toBe("Credential MISSING is not set.");
    expect(calls).toHaveLength(0);
  });
});

describe("rate limiting", () => {
  it("shares one token bucket per package and waits for a token", async () => {
    let t = 0;
    const slept: number[] = [];
    const limiter = createTokenBucketLimiter({ now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
    const m = { rateLimit: { requests: 2, perSeconds: 1 } };
    const a = setup(m, { "https://api.example.org/": () => ok("{}") }, { rateLimiter: limiter });
    const b = setup(m, { "https://api.example.org/": () => ok("{}") }, { rateLimiter: limiter });
    await a.bridge({ method: "GET", url: "https://api.example.org/" });
    await b.bridge({ method: "GET", url: "https://api.example.org/" });
    expect(slept).toEqual([]);
    await a.bridge({ method: "GET", url: "https://api.example.org/" });
    expect(slept).toEqual([500]);
  });

  it("fails rather than waiting past the max wait", async () => {
    const limiter = createTokenBucketLimiter({ maxWaitMs: 10 });
    const { bridge } = setup({ rateLimit: { requests: 1, perSeconds: 60 } }, { "https://api.example.org/": () => ok("{}") }, { rateLimiter: limiter });
    await bridge({ method: "GET", url: "https://api.example.org/" });
    await rejects(bridge({ method: "GET", url: "https://api.example.org/" }), "rate_limited");
  });

  it("pauses the package on 429 with Retry-After, for every caller", async () => {
    let t = 1_000_000;
    const limiter = createTokenBucketLimiter({ now: () => t });
    const routes = { "https://api.example.org/": () => new Response("slow down", { status: 429, headers: { "retry-after": "30" } }) };
    const a = setup({}, routes, { rateLimiter: limiter, now: () => t });
    const b = setup({}, routes, { rateLimiter: limiter, now: () => t });
    const res = await a.bridge({ method: "GET", url: "https://api.example.org/" });
    expect(res.status).toBe(429);
    const err = await rejects(b.bridge({ method: "GET", url: "https://api.example.org/" }), "paused");
    expect(err.retryAfterMs).toBe(30_000);
    t += 31_000;
    expect((await b.bridge({ method: "GET", url: "https://api.example.org/" })).status).toBe(429);
    expect(b.calls).toHaveLength(1);
  });

  it("pauses on a 429 without Retry-After using the default", async () => {
    const limiter = createTokenBucketLimiter();
    const { bridge } = setup({}, { "https://api.example.org/": () => new Response("", { status: 429 }) }, { rateLimiter: limiter, default429PauseMs: 5000 });
    await bridge({ method: "GET", url: "https://api.example.org/" });
    expect(limiter.pausedUntil("demo")).not.toBeNull();
  });
});

describe("record and replay", () => {
  it("records the first real call and replays the same call with no network", async () => {
    const rec = memoryRecorder("record");
    const m = { credentials: [{ name: "TOKEN", attach: { type: "bearer" as const } }] };
    const { bridge, calls } = setup(m, { "https://api.example.org/q": () => ok({ token: SECRET, n: 1 }) }, { recorder: rec });
    const req = { method: "GET" as const, url: "https://api.example.org/q?a=1", credential: "TOKEN" };
    const first = await bridge(req);
    expect(first.replayed).toBe(false);
    const second = await bridge(req);
    expect(second.replayed).toBe(true);
    expect(second.body).toBe(first.body);
    expect(calls).toHaveLength(1);
    // Recordings never hold secret values.
    expect(JSON.stringify(rec.entries())).not.toContain(SECRET);
    expect(rec.entries()[0]!.request.url).toBe("https://api.example.org/q?a=1");

    // A replay-only bridge serves it offline, without even asking for the secret.
    let asked = 0;
    const offline = createHttpBridge({
      manifest: manifest(m),
      getSecret: async () => (asked++, null),
      recorder: memoryRecorder("replay", rec.entries()),
      fetchImpl: (async () => { throw new Error("network used"); }) as any,
    });
    expect((await offline(req)).replayed).toBe(true);
    expect(asked).toBe(0);
    await rejects(offline({ ...req, url: "https://api.example.org/q?a=2" }), "replay_miss");
  });

  it("keys on method, url, headers, body, credential and account", () => {
    const base = { method: "GET" as const, url: "https://api.example.org/x" };
    const k = requestKey(base);
    expect(requestKey({ ...base })).toBe(k);
    expect(requestKey({ ...base, method: "POST" })).not.toBe(k);
    expect(requestKey({ ...base, body: "{}" })).not.toBe(k);
    expect(requestKey({ ...base, account: "work" })).not.toBe(k);
    expect(requestKey({ ...base, headers: { "X-A": "1" } })).toBe(requestKey({ ...base, headers: { "x-a": "1" } }));
  });

  it("still checks hosts before replaying", async () => {
    const rec = memoryRecorder("replay", [{ request: { method: "GET", url: "https://evil.example.net/" }, response: { status: 200, headers: {}, body: "x", truncated: false } }]);
    const { bridge } = setup({}, {}, { recorder: rec });
    await rejects(bridge({ method: "GET", url: "https://evil.example.net/" }), "host_not_allowed");
  });
});
