// Critical-path tests only: short, fast, no real network.
import { describe, expect, it } from "vitest";
import { LuaFactory } from "wasmoon";
import {
  BridgeError,
  createHttpBridge,
  createOAuthTokenCache,
  createTokenBucketLimiter,
  inngestSandboxDriver,
  pauseIdleSandboxes,
  memoryRecorder,
  seedPackages,
  SHIM_NAME,
  validatePackage,
  wasmDriver,
} from "../src/index";
import { fakeFetch, manifest, ok } from "./helpers";

const SECRET = "s3cr3t-value-123456";
const noNetwork = (async () => { throw new Error("network used"); }) as unknown as typeof fetch;
const hn = seedPackages().find((p) => p.manifest.name === "hackernews")!;
const hnReplay = () =>
  createHttpBridge({
    manifest: hn.manifest,
    getSecret: async () => null,
    recorder: memoryRecorder("replay", hn.fixtures),
    rateLimiter: createTokenBucketLimiter(),
    fetchImpl: noNetwork,
  });

async function code(p: Promise<unknown>) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(BridgeError);
  return (err as BridgeError).code;
}

describe("critical path", () => {
  it("validation blocks wildcard hosts and secrets read from the environment", () => {
    const r = validatePackage(manifest({ hosts: ["*.example.org"] }), {
      "tools/fetch_thing.lua": 'local k = os.getenv("TOKEN")\nreturn function() return k end',
    });
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.code)).toEqual(expect.arrayContaining(["host_invalid", "forbidden_api"]));
  });

  it("bridge refuses an undeclared host and a redirect to one", async () => {
    const f = fakeFetch({
      "https://api.example.org/out": () => new Response(null, { status: 302, headers: { location: "https://evil.example.net/x" } }),
    });
    const bridge = createHttpBridge({ manifest: manifest(), getSecret: async () => null, rateLimiter: createTokenBucketLimiter(), fetchImpl: f.impl });
    expect(await code(bridge({ method: "GET", url: "https://evil.example.net/" }))).toBe("host_not_allowed");
    expect(await code(bridge({ method: "GET", url: "https://api.example.org/out" }))).toBe("redirect_not_allowed");
    expect(f.calls.map((c) => c.url)).toEqual(["https://api.example.org/out"]);
  });

  it("bridge attaches the credential and redacts it from the response", async () => {
    const f = fakeFetch({ "https://api.example.org/me": (c) => ok({ echo: c.headers.authorization }, { "x-echo": c.headers.authorization! }) });
    const bridge = createHttpBridge({
      manifest: manifest({ credentials: [{ name: "TOKEN", attach: { type: "bearer" } }] }),
      getSecret: async () => SECRET,
      rateLimiter: createTokenBucketLimiter(),
      fetchImpl: f.impl,
    });
    const res = await bridge({ method: "GET", url: "https://api.example.org/me", credential: "TOKEN" });
    expect(f.calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(JSON.stringify(res)).not.toContain(SECRET);
    expect(res.body).toContain("[redacted]");
  });

  it("a connector's only credential is attached when the tool doesn't name it; false sends none", async () => {
    const f = fakeFetch({ "https://api.example.org/me": (c) => ok({ auth: !!c.headers.authorization }) });
    const bridge = createHttpBridge({
      manifest: manifest({ credentials: [{ name: "TOKEN", attach: { type: "bearer" } }] }),
      getSecret: async () => SECRET,
      rateLimiter: createTokenBucketLimiter(),
      fetchImpl: f.impl,
    });
    await bridge({ method: "GET", url: "https://api.example.org/me" });
    expect(f.calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    await bridge({ method: "GET", url: "https://api.example.org/me", credential: false });
    expect(f.calls[1]!.headers.authorization).toBeUndefined();
  });

  it("test recordings keep successes only, so a fixed sign-in isn't hidden by a replayed 401", async () => {
    const f = fakeFetch({ "https://api.example.org/no": () => new Response("{}", { status: 401 }), "https://api.example.org/me": () => ok({ hi: 1 }) });
    const rec = memoryRecorder("record");
    const bridge = createHttpBridge({ manifest: manifest(), getSecret: async () => null, recorder: rec, rateLimiter: createTokenBucketLimiter(), fetchImpl: f.impl });
    await bridge({ method: "GET", url: "https://api.example.org/no" });
    await bridge({ method: "GET", url: "https://api.example.org/me" });
    expect(rec.entries()).toHaveLength(1);
  });

  it("reddit: app-only OAuth token is fetched once, reused, attached host-side and never shown to Lua", async () => {
    const reddit = seedPackages().find((p) => p.manifest.name === "reddit")!;
    const TOKEN = "app-token-abcdef123456";
    const f = fakeFetch({
      "https://www.reddit.com/api/v1/access_token": () => ok({ access_token: TOKEN, token_type: "bearer", expires_in: 86400 }),
      // The API echoes the auth header back, so a leak would show up in the tool output.
      "https://oauth.reddit.com/": (c) => ok({ data: { children: [{ data: { id: "a1", title: c.headers.authorization } }] } }),
    });
    const bridge = createHttpBridge({
      manifest: reddit.manifest,
      getSecret: async (n) => ({ REDDIT_CLIENT_ID: "client-id-1", REDDIT_CLIENT_SECRET: "client-secret-1" })[n] ?? null,
      rateLimiter: createTokenBucketLimiter(),
      tokenCache: createOAuthTokenCache(),
      fetchImpl: f.impl,
    });
    const results = [];
    for (const ex of reddit.examples) {
      results.push(await wasmDriver.run({ manifest: reddit.manifest, files: reddit.files, tool: ex.tool, input: ex.input, storage: {} }, bridge));
    }
    const tokenCalls = f.calls.filter((c) => c.url.includes("access_token"));
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]!.headers.authorization).toBe(`Basic ${Buffer.from("client-id-1:client-secret-1").toString("base64")}`);
    const apiCalls = f.calls.filter((c) => c.url.startsWith("https://oauth.reddit.com/"));
    expect(apiCalls.map((c) => c.headers.authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    for (const r of results) {
      expect(r.error).toBeNull();
      expect(JSON.stringify(r)).not.toContain(TOKEN);
      expect((r.output as any).posts[0].title).toContain("[redacted]");
    }
    // Recorded fixtures replay offline with no secrets.
    const replay = createHttpBridge({ manifest: reddit.manifest, getSecret: async () => null, recorder: memoryRecorder("replay", reddit.fixtures), rateLimiter: createTokenBucketLimiter(), fetchImpl: noNetwork });
    const ex = reddit.examples[0]!;
    const res = await wasmDriver.run({ manifest: reddit.manifest, files: reddit.files, tool: ex.tool, input: ex.input, storage: {} }, replay);
    expect(res.replayed).toBe(true);
    expect((res.output as any).posts.length).toBeGreaterThan(0);
  });

  it("every seed validates cleanly and has a recorded example for its first read tool", () => {
    const pkgs = seedPackages();
    expect(new Set(pkgs.map((p) => p.manifest.name)).size).toBe(pkgs.length);
    const problems = pkgs.flatMap((p) => {
      const name = p.manifest.name;
      const v = validatePackage(p.manifest, p.files);
      const firstRead = p.manifest.tools.find((t) => t.effect === "read");
      return [
        ...v.errors.map((e) => `${name}: ${e.code} ${e.message}`),
        ...v.warnings.map((w) => `${name}: warning ${w.code}`),
        ...(firstRead && !p.examples.some((e) => e.tool === firstRead.name) ? [`${name}: no example for ${firstRead.name}`] : []),
        ...(firstRead && p.fixtures.length === 0 ? [`${name}: no fixtures`] : []),
        ...p.manifest.credentials.filter((c) => !/^[A-Z][A-Z0-9_]+$/.test(c.name)).map((c) => `${name}: credential ${c.name}`),
      ];
    });
    expect(problems).toEqual([]);
  });

  it("a pool connector (Attio) replays its search offline through the WASM driver", async () => {
    const attio = seedPackages().find((p) => p.manifest.name === "attio")!;
    const bridge = createHttpBridge({ manifest: attio.manifest, getSecret: async () => null, recorder: memoryRecorder("replay", attio.fixtures), rateLimiter: createTokenBucketLimiter(), fetchImpl: noNetwork });
    const ex = attio.examples[0]!;
    const res = await wasmDriver.run({ manifest: attio.manifest, files: attio.files, tool: ex.tool, input: ex.input, storage: {} }, bridge);
    expect(res.error).toBeNull();
    expect(res.replayed).toBe(true);
    expect((res.output as any).records.map((r: any) => r.object)).toEqual(["companies", "people"]);
  });

  it("WASM driver runs a seed tool end to end from a recording", async () => {
    const ex = hn.examples[0]!;
    const res = await wasmDriver.run({ manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} }, hnReplay());
    expect(res.error).toBeNull();
    expect(res.replayed).toBe(true);
    expect((res.output as any).stories.length).toBeGreaterThan(0);
  });

  it("WASM driver polls a seed watch from a recording: stable ids, a cursor, GET only", async () => {
    const ex = hn.watchExamples![0]!;
    const res = await wasmDriver.runWatch!({ manifest: hn.manifest, files: hn.files, watch: ex.watch, state: {}, params: ex.params }, hnReplay());
    expect(res.error).toBeNull();
    expect(res.replayed).toBe(true);
    expect(res.events.length).toBeGreaterThan(0);
    expect(res.events[0]).toMatchObject({ id: expect.any(String), title: expect.any(String) });
    expect(typeof res.state.since).toBe("number");

    const m = manifest({ watches: [{ name: "poke", description: "", intervalSeconds: 60 }] });
    const files = { "tools/fetch_thing.lua": "return function() end", "watches/poke.lua": 'return function() innbot.http.request({ method = "POST", url = "https://api.example.org/x" }) end' };
    const post = await wasmDriver.runWatch!({ manifest: m, files, watch: "poke", state: {}, params: {} }, async () => ok({}) as never);
    expect(post.error).toMatch(/only GET/);
    // Every declared watch needs its file.
    expect(validatePackage(m, { "tools/fetch_thing.lua": files["tools/fetch_thing.lua"] }).errors.map((e) => e.code)).toContain("watch_file_missing");
  });

  it("sandbox driver sets up once and runs the tool through the innbot_http sandbox tool (mocked step)", async () => {
    // Stand-in for step.sandbox: records steps and runs the real run.lua in one shared wasmoon
    // factory, with io.popen routed to the real shim handler from inngest/experimental.
    const factory = new LuaFactory();
    const fs = new Map<string, string>();
    const steps: { op: string; id: string; opts?: any }[] = [];
    const sandbox = {
      status: "RUNNING",
      files: { write: async (id: string, f: { path: string; data: string }) => (steps.push({ op: "write", id }), fs.set(f.path, f.data)) },
      commands: {
        async run(id: string, cmd: string[], o: any = {}) {
          steps.push({ op: "run", id, opts: o });
          const script = cmd[2]!;
          if (script.includes("test -f") || script.startsWith("test -x")) return { exitCode: 1, stdout: "", stderr: "" }; // a fresh sandbox
          if (!script.includes("lua5.4 run.lua")) return { exitCode: 0, stdout: "", stderr: "" };
          const [, tool, inPath, stPath] = /lua5\.4 run\.lua (\S+) (\S+) (\S+)/.exec(script)!;
          const dir = /cd (\S+)/.exec(script)![1]!;
          for (const [p, d] of fs) if (p.startsWith(dir + "/")) await factory.mountFile("/" + p.slice(dir.length + 1), d);
          await factory.mountFile(inPath!, o.environment.INNBOT_INPUT);
          await factory.mountFile(stPath!, o.environment.INNBOT_STORAGE);
          const shim = o.shims.find((x: any) => x.name === SHIM_NAME);
          const lua = await factory.createEngine();
          let stdout = "";
          lua.global.set("__out", (s: string) => { stdout += s; });
          // What the `innbot-http` shim prints: its handler's reply.
          lua.global.set("__tool", async (stdin: string) => (await shim.handle({ stdin, reply: (exit: number, out: any) => ({ exit, ...out }) })).stdout);
          lua.global.set("__arg", ["/run.lua", tool, inPath, stPath]);
          await lua.doString(`
            arg = { [0] = __arg[1], __arg[2], __arg[3], __arg[4] }
            io.stdout = { write = function(_, ...) for _, s in ipairs({...}) do __out(tostring(s)) end end, flush = function() end }
            io.popen = function(c)
              local f = assert(io.open(c:match("< '(.-)'"), "rb")); local stdin = f:read("a"); f:close()
              assert(c:find("innbot-http <", 1, true))
              local out = __tool(stdin):await()
              return { read = function() return out end, close = function() return true, "exit", 0 end }
            end
            local f = assert(io.open("/run.lua", "rb")); local src = f:read("a"); f:close()
            assert(load(src, "=run.lua"))()`);
          lua.global.close();
          return { exitCode: 0, stdout, stderr: "" };
        },
      },
    };
    // The first create loses a race with a parallel call to the same connector.
    let raced = false;
    const step = {
      sleep: async (id: string) => void steps.push({ op: "sleep", id }),
      sandbox: {
        create: async (id: string, o: any) => {
          steps.push({ op: "create", id, opts: o });
          if (!raced) {
            raced = true;
            throw new Error("Sandbox name is already in use");
          }
          return sandbox;
        },
      },
    };

    const ex = hn.examples[0]!;
    const res = await inngestSandboxDriver.run({ manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} }, hnReplay(), { step });
    expect(res.error).toBeNull();
    expect(res.driver).toBe("inngest-sandbox");
    expect((res.output as any).stories.length).toBeGreaterThan(0);
    expect(steps[0]!.opts.name).toMatch(/^innbot-hackernews-[0-9a-f]{16}$/);
    expect(steps.slice(0, 3).map((s) => s.op)).toEqual(["create", "sleep", "create"]); // waited, then got the winner's sandbox
    expect(steps[2]!.opts.name).toBe(steps[0]!.opts.name);
    expect(steps.some((s) => s.id.includes("install-lua"))).toBe(true);
    expect(steps.filter((s) => s.op === "write").length).toBe(7); // the shim binary + 3 harness + 2 tools + 1 watch
    // The SDK never uploads the binary its shims link to, so the driver does, once per sandbox.
    expect(steps.some((s) => s.id.endsWith("write-inngest-tool"))).toBe(true);
    expect(steps.find((s) => s.id.endsWith("install-inngest-tool"))).toBeTruthy();
    const call = steps.find((s) => s.id.includes("-call-"))!;
    expect(call.opts.shims.map((x: any) => x.name)).toEqual([SHIM_NAME]); // answered inline: no step or saved state per request
    expect(call.opts.tools).toBeUndefined();
    expect(call.opts.environment.INNBOT_HTTP_CMD).toBe(SHIM_NAME);
  });

  it("sandbox driver resumes a sandbox whose name stays taken, or moves to the next name if it's ending", async () => {
    const run = async (heldStatus: string) => {
      const ops: string[] = [];
      const running = { status: "RUNNING", files: { write: async () => {} }, commands: { run: async (id: string) => (ops.push(id), { exitCode: 0, stdout: "", stderr: "" }) } };
      const paused = (name: string) => ({ name, status: "PAUSED", resume: async (id: string) => (ops.push(id), running) });
      const names: string[] = [];
      const step = {
        sleep: async () => {},
        sandbox: {
          create: async (_id: string, o: any) => {
            names.push(o.name);
            expect(o.runningTimeout).toBe(false);
            if (!o.name.endsWith("-2")) throw new Error("Sandbox name is already in use"); // held for good
            return paused(o.name);
          },
          list: async () => ({ items: [{ ...paused(names[0]!), status: heldStatus }, paused("someone-else")], page: { hasMore: false } }),
        },
      };
      const ex = hn.examples[0]!;
      await inngestSandboxDriver.run({ manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} }, hnReplay(), { step });
      expect(ops.some((id) => id.includes("-call-"))).toBe(true);
      return { names, resumed: ops[0]! };
    };
    const kept = await run("PAUSED"); // create refused a paused sandbox: found and resumed, same name
    expect(kept.names).toEqual([kept.names[0], kept.names[0]]);
    expect(kept.resumed).toMatch(/find-g1-resume$/);
    const moved = await run("TERMINATING");
    expect(moved.names).toEqual([moved.names[0], moved.names[0], `${moved.names[0]}-2`]);
    expect(moved.resumed).toMatch(/create-g2-0-resume$/);
  });

  it("idle sweep pauses only innbot sandboxes with no call in flight and no recent use", async () => {
    const paused: string[] = [];
    const sb = (name: string, status: string, stdout: string) => ({
      id: name, name, status,
      commands: { run: async () => ({ exitCode: 0, stdout: `${stdout}\n`, stderr: "" }) },
      pause: async () => void paused.push(name),
    });
    const step = {
      sandbox: {
        list: async () => ({
          items: [sb("innbot-a-1", "RUNNING", "idle"), sb("innbot-b-1", "RUNNING", "busy"), sb("innbot-c-1", "PAUSED", "idle"), sb("other-app", "RUNNING", "idle")],
          page: { hasMore: false },
        }),
      },
    };
    const res = await pauseIdleSandboxes(step);
    expect(paused).toEqual(["innbot-a-1"]);
    expect(res.busy).toEqual(["innbot-b-1"]);
  });
});
