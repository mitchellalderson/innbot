import { describe, expect, it } from "vitest";
import type { BridgeResponse, HttpBridge } from "../src/index";
import { createHttpBridge, createTokenBucketLimiter, createWasmDriver, memoryRecorder, seedPackages, wasmDriver } from "../src/index";
import { manifest } from "./helpers";

const run = (src: string, opts: { input?: unknown; storage?: Record<string, unknown>; bridge?: HttpBridge; m?: Parameters<typeof manifest>[0]; files?: Record<string, string> } = {}) =>
  wasmDriver.run(
    { manifest: manifest(opts.m), files: { "tools/fetch_thing.lua": src, ...opts.files }, tool: "fetch_thing", input: opts.input ?? {}, storage: opts.storage ?? {} },
    opts.bridge ?? (async () => ({ status: 200, headers: {}, body: "{}", truncated: false })),
  );

describe("seed packages replay offline through the WASM driver", () => {
  for (const pkg of seedPackages()) {
    for (const ex of pkg.examples) {
      it(`${pkg.manifest.name}.${ex.tool}`, async () => {
        expect(pkg.fixtures.length).toBeGreaterThan(0);
        const bridge = createHttpBridge({
          manifest: pkg.manifest,
          getSecret: async () => null, // replays never need the secret
          recorder: memoryRecorder("replay", pkg.fixtures),
          rateLimiter: createTokenBucketLimiter(),
          fetchImpl: (async () => { throw new Error("network used"); }) as any,
        });
        const res = await wasmDriver.run({ manifest: pkg.manifest, files: pkg.files, tool: ex.tool, input: ex.input, storage: {} }, bridge);
        expect(res.error).toBeNull();
        expect(res.ok).toBe(true);
        expect(res.driver).toBe("wasm");
        expect(res.replayed).toBe(true);
        expect(res.httpCalls).toBeGreaterThan(0);
        const out = res.output as any;
        switch (`${pkg.manifest.name}.${ex.tool}`) {
          case "hackernews.search_stories":
            expect(out.stories.length).toBeGreaterThan(0);
            expect(out.stories[0].hn_url).toMatch(/^https:\/\/news\.ycombinator\.com\/item\?id=\d+$/);
            break;
          case "hackernews.top_comments":
            expect(out.comments.length).toBeGreaterThan(0);
            expect(out.comments[0].text).not.toMatch(/<p>/);
            break;
          case "reddit.search_posts":
          case "reddit.subreddit_top":
            expect(out.posts).toHaveLength(3);
            expect(out.posts[0].permalink).toMatch(/^https:\/\/www\.reddit\.com\/r\//);
            break;
          case "rss.read_feed":
            expect(out.items).toHaveLength(5);
            expect(out.items[0].title).toBeTruthy();
            expect(out.items[0].link).toMatch(/^https?:\/\//);
            break;
          case "x-search.search_recent":
            expect(out.posts[0].author).toBe("buildwithjess");
            expect(out.posts[0].url).toBe("https://x.com/buildwithjess/status/1989001");
            break;
          case "webhook-poster.post_message":
            expect(out).toEqual({ posted: true, channel: "C0MARKETING", ts: "1763251200.000100" });
            break;
          default:
            throw new Error("example without assertions");
        }
      });
    }
  }
});

describe("WASM driver", () => {
  it("passes input, keeps logs and returns updated storage", async () => {
    const res = await run(
      `return function(input)
         innbot.log("count", input.n)
         print("via print", { a = 1 })
         local seen = (innbot.storage.get("seen") or 0) + 1
         innbot.storage.set("seen", seen)
         return { doubled = input.n * 2, seen = seen, list = { 1, 2, 3 }, utf = "héllo ✓" }
       end`,
      { input: { n: 21 }, storage: { seen: 4 } },
    );
    expect(res.ok).toBe(true);
    expect(res.output).toEqual({ doubled: 42, seen: 5, list: [1, 2, 3], utf: "héllo ✓" });
    expect(res.logs).toEqual(["count 21", 'via print {"a":1}']);
    expect(res.storage).toEqual({ seen: 5 });
  });

  it("gives tools no io, os, files, debug, load or package", async () => {
    const res = await run(`return function()
      return {
        io = io == nil, getenv = os.getenv == nil, execute = os.execute == nil, debug = debug == nil,
        load = load == nil, dofile = dofile == nil, loadfile = loadfile == nil, package = package == nil,
        time = type(os.time()) == "number",
        req = select(2, pcall(require, "os")),
      }
    end`);
    expect(res.ok).toBe(true);
    const o = res.output as any;
    for (const k of ["io", "getenv", "execute", "debug", "load", "dofile", "loadfile", "package", "time"]) expect(o[k], k).toBe(true);
    expect(o.req).toMatch(/require is limited/);
  });

  it("lets tools require lib modules", async () => {
    const res = await run(`local util = require("lib.util") return function() return util.twice(4) end`, {
      files: { "lib/util.lua": "return { twice = function(x) return x * 2 end }" },
    });
    expect(res.output).toBe(8);
  });

  it("turns bridge refusals into Lua errors the tool can catch", async () => {
    const bridge = createHttpBridge({ manifest: manifest(), getSecret: async () => null, rateLimiter: createTokenBucketLimiter(), fetchImpl: (async () => new Response("{}")) as any });
    const res = await run(
      `return function()
         local ok, err = pcall(innbot.http.request, { url = "https://evil.example.net/x" })
         return { ok = ok, err = err }
       end`,
      { bridge },
    );
    expect(res.ok).toBe(true);
    expect((res.output as any).ok).toBe(false);
    expect((res.output as any).err).toMatch(/evil\.example\.net is not one of this connector's hosts/);

    const uncaught = await run(`return function() return innbot.http.request{ url = "https://evil.example.net/x" } end`, { bridge });
    expect(uncaught.ok).toBe(false);
    expect(uncaught.error).toMatch(/not one of this connector's hosts/);
  });

  it("never shows the tool a credential value", async () => {
    const secret = "tok-very-secret-123456";
    const seen: string[] = [];
    const bridge = createHttpBridge({
      manifest: manifest({ credentials: [{ name: "DEMO_TOKEN", attach: { type: "bearer" } }] }),
      getSecret: async () => secret,
      rateLimiter: createTokenBucketLimiter(),
      fetchImpl: (async (_u: any, init: any) => {
        seen.push(new Headers(init.headers).get("authorization") ?? "");
        return new Response(JSON.stringify({ youSent: new Headers(init.headers).get("authorization") }));
      }) as any,
    });
    const res = await run(`return function() local r = innbot.http.request{ url = "https://api.example.org/me", credential = "DEMO_TOKEN" } return r.body end`, { bridge });
    expect(seen).toEqual([`Bearer ${secret}`]);
    expect(res.ok).toBe(true);
    expect(JSON.stringify(res)).not.toContain(secret);
  });

  it("reports syntax errors and a missing return function", async () => {
    expect((await run("return function( end")).error).toMatch(/Syntax error/);
    expect((await run("return 42")).error).toMatch(/must return function/);
  });

  it("stops a runaway tool at the time limit", async () => {
    const res = await run("return function() while true do end end", { m: { limits: { timeoutMs: 300, memoryMb: 32, maxResponseBytes: 1000 } } });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/ran out of time/);
    expect(res.durationMs).toBeLessThan(3000);
  });

  it("stops a tool that goes over its memory limit", async () => {
    const res = await run(`return function() local t = {} for i = 1, 1e8 do t[i] = string.rep("x", 64) .. i end return #t end`, {
      m: { limits: { timeoutMs: 20_000, memoryMb: 16, maxResponseBytes: 1000 } },
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/memory/i);
  });

  it("refuses money-moving tools and undeclared tools before running", async () => {
    const bridge: HttpBridge = async () => { throw new Error("should not run"); };
    const m = manifest({ tools: [{ name: "pay", description: "", effect: "write", untrusted: false, idempotent: false, movesMoney: true, input: {} }] });
    const pay = await wasmDriver.run({ manifest: m, files: { "tools/pay.lua": "return function() end" }, tool: "pay", input: {}, storage: {} }, bridge);
    expect(pay.error).toMatch(/moves money/);
    const nope = await wasmDriver.run({ manifest: manifest(), files: {}, tool: "other", input: {}, storage: {} }, bridge);
    expect(nope.error).toMatch(/not declared/);
  });

  it("keeps calls isolated (fresh state per call)", async () => {
    const src = `return function() _G.counter = (_G.counter or 0) + 1 return counter end`;
    expect((await run(src)).output).toBe(1);
    expect((await run(src)).output).toBe(1);
  });

  it("round-trips JSON edge cases through json.lua", async () => {
    const input = { s: 'quote " back \\ nl \n tab \t uni é 😀', n: -1.5e-7, big: 9007199254740991, t: true, f: false, nested: { a: [[], {}] } };
    const res = await run(`return function(input) return input end`, { input });
    expect(res.ok).toBe(true);
    const out = res.output as any;
    expect(out.s).toBe(input.s);
    expect(out.n).toBeCloseTo(input.n);
    expect(out.big).toBe(input.big);
    expect(out.t).toBe(true);
    expect(out.f).toBe(false);
  });

  it("honours a driver-level timeout cap", async () => {
    const d = createWasmDriver({ maxTimeoutMs: 200 });
    const slow: HttpBridge = () => new Promise<BridgeResponse>((r) => setTimeout(() => r({ status: 200, headers: {}, body: "{}", truncated: false }), 2000));
    const res = await d.run({ manifest: manifest(), files: { "tools/fetch_thing.lua": "return function() innbot.http.request{url='https://api.example.org'} return 1 end" }, tool: "fetch_thing", input: {}, storage: {} }, slow);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/ran out of time/);
  });
});
