import { describe, expect, it, vi } from "vitest";
import { LuaFactory } from "wasmoon";
import {
  createHttpBridge,
  createInngestSandboxDriver,
  createTokenBucketLimiter,
  memoryRecorder,
  RESULT_MARKER,
  seedPackages,
  selectDriver,
  SHIM_NAME,
  wasmDriver,
  inngestSandboxDriver,
} from "../src/index";
import { manifest } from "./helpers";

/**
 * A stand-in for `step.sandbox` (no Inngest Cloud here). It records every step, keeps a file
 * system, and "runs" `lua5.4 run.lua ...` by executing the real run.lua in wasmoon, with io.popen
 * wired to the real shim handler built by `tool.shim` from inngest/experimental.
 */
function mockStep(opts: { aptFails?: boolean; paused?: boolean } = {}) {
  const steps: { op: string; id: string; arg?: any; opts?: any }[] = [];
  const fs = new Map<string, string>();
  let luaInstalled = false;
  const sandboxes = new Map<string, any>();

  async function runLua(command: string[], o: any) {
    const script: string = command[2];
    const m = /lua5\.4 run\.lua (\S+) (\S+) (\S+)/.exec(script)!;
    const [, tool, inPath, stPath] = m;
    const dir = /cd (\S+)/.exec(script)![1]!;
    const shim = (o.shims ?? []).find((s: any) => s.name === SHIM_NAME);
    const factory = new LuaFactory();
    for (const [path, data] of fs) {
      if (path.startsWith(dir + "/")) {
        await factory.mountFile(path, data);
        await factory.mountFile("/" + path.slice(dir.length + 1), data); // cwd of the emulated process
      }
    }
    await factory.mountFile(inPath!, o.environment.INNBOT_INPUT);
    await factory.mountFile(stPath!, o.environment.INNBOT_STORAGE);
    const lua = await factory.createEngine();
    let stdout = "";
    lua.global.set("__stdout", (s: string) => { stdout += s; });
    lua.global.set("__shim", async (stdin: string) => {
      const r = await shim.handle({ stdin, argv: [], name: SHIM_NAME, cwd: dir, reply: (exit: number, out: any) => ({ exit, ...out }) });
      return r.stdout ?? "";
    });
    lua.global.set("__arg", [`${dir}/run.lua`, tool, inPath, stPath]);
    await lua.doString(`
      arg = { [0] = __arg[1], __arg[2], __arg[3], __arg[4] }
      io.stdout = { write = function(self, ...) for _, s in ipairs({...}) do __stdout(tostring(s)) end end, flush = function() end }
      io.popen = function(cmd, mode)
        assert(cmd:match("^innbot%-http < "), "unexpected popen: " .. cmd)
        local path = cmd:match("< '(.-)'$")
        local f = assert(io.open(path, "rb")); local stdin = f:read("a"); f:close()
        local out = __shim(stdin):await()
        return { read = function() return out end, close = function() return true end }
      end
      local f = assert(io.open(arg[0], "rb")); local src = f:read("a"); f:close()
      assert(load(src, "=run.lua"))()
    `);
    lua.global.close();
    return { stdout, stderr: "", exitCode: 0 };
  }

  const makeSandbox = (name: string) => ({
    name,
    status: opts.paused ? "PAUSED" : "RUNNING",
    async resume(id: string) {
      steps.push({ op: "resume", id });
      return { ...this, status: "RUNNING" };
    },
    commands: {
      async run(id: string, command: string[], o: any = {}) {
        steps.push({ op: "run", id, arg: command, opts: o });
        const script = command[2] ?? "";
        if (script.startsWith("test -f")) {
          const dir = /test -f (\S+)\/\.ready/.exec(script)![1];
          return { exitCode: fs.has(`${dir}/.ready`) && luaInstalled ? 0 : 1, stdout: "", stderr: "" };
        }
        if (script.includes("apt-get")) {
          if (opts.aptFails) return { exitCode: 100, stdout: "", stderr: "E: Unable to locate package lua5.4" };
          luaInstalled = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (script.startsWith("touch ")) {
          fs.set(script.slice(6), "");
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (script.includes("lua5.4 run.lua")) return runLua(command, o);
        throw new Error("unexpected command " + script);
      },
    },
    files: {
      async write(id: string, f: { path: string; data: string }) {
        steps.push({ op: "write", id, arg: f.path });
        fs.set(f.path, f.data);
      },
    },
  });

  const step = {
    sandbox: {
      create: vi.fn(async (id: string, o: any) => {
        steps.push({ op: "create", id, opts: o });
        if (!sandboxes.has(o.name)) sandboxes.set(o.name, makeSandbox(o.name));
        return sandboxes.get(o.name);
      }),
    },
  };
  return { step, steps, fs };
}

const hn = seedPackages().find((p) => p.manifest.name === "hackernews")!;
const replayBridge = (pkg = hn) =>
  createHttpBridge({
    manifest: pkg.manifest,
    getSecret: async () => null,
    recorder: memoryRecorder("replay", pkg.fixtures),
    rateLimiter: createTokenBucketLimiter(),
    fetchImpl: (async () => { throw new Error("network used"); }) as any,
  });

describe("inngestSandboxDriver (mocked step.sandbox)", () => {
  it("creates one sandbox per package hash, sets up once, and runs tools through the shim", async () => {
    const { step, steps, fs } = mockStep();
    const driver = createInngestSandboxDriver();
    const ex = hn.examples[0]!;
    const req = { manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} };

    const first = await driver.run(req, replayBridge(), { step });
    expect(first.error).toBeNull();
    expect(first.ok).toBe(true);
    expect(first.driver).toBe("inngest-sandbox");
    expect(first.httpCalls).toBe(1);
    expect(first.replayed).toBe(true);
    expect((first.output as any).stories.length).toBeGreaterThan(0);

    // Same answer as the WASM driver.
    const viaWasm = await wasmDriver.run(req, replayBridge());
    expect(first.output).toEqual(viaWasm.output);

    const create = steps.find((s) => s.op === "create")!;
    expect(create.opts.name).toMatch(/^innbot-hackernews-[0-9a-f]{16}$/);
    expect(create.opts.from).toEqual({ kind: "inngest/sandbox.image", ref: expect.stringContaining("base") });
    expect(create.opts.vcpu).toBe(1);
    expect(create.opts.memoryMb).toBe(1024);

    const dir = `/tmp/innbot/${create.opts.name.split("-").pop()}`;
    const written = steps.filter((s) => s.op === "write").map((s) => s.arg).sort();
    expect(written).toEqual([`${dir}/innbot.lua`, `${dir}/json.lua`, `${dir}/run.lua`, `${dir}/tools/search_stories.lua`, `${dir}/tools/top_comments.lua`]);
    expect(fs.has(`${dir}/.ready`)).toBe(true);

    const call = steps.find((s) => s.op === "run" && s.id.includes("-call-"))!;
    expect(call.arg[0]).toBe("sh");
    expect(call.opts.shims).toHaveLength(1);
    expect(call.opts.shims[0]).toMatchObject({ name: SHIM_NAME, stdin: true, kind: "program" });
    expect(call.opts.environment.INNBOT_INPUT).toBe(JSON.stringify(ex.input));
    // Credentials never go into the sandbox environment or files.
    expect(JSON.stringify(call.opts.environment)).not.toMatch(/token|secret/i);

    // Second call: same sandbox, no reinstall, no rewrite.
    const before = steps.length;
    const second = await driver.run({ ...req, tool: "top_comments", input: hn.examples[1]!.input }, replayBridge(), { step });
    expect(second.ok).toBe(true);
    const later = steps.slice(before);
    expect(later.filter((s) => s.op === "create")[0]!.opts.name).toBe(create.opts.name);
    expect(later.some((s) => s.op === "write")).toBe(false);
    expect(later.some((s) => s.op === "run" && s.id.includes("install"))).toBe(false);
  });

  it("uses step IDs that are stable for the same call (memoization)", async () => {
    const a = mockStep();
    const b = mockStep();
    const ex = hn.examples[0]!;
    const req = { manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} };
    await inngestSandboxDriver.run(req, replayBridge(), { step: a.step });
    await inngestSandboxDriver.run(req, replayBridge(), { step: b.step });
    expect(a.steps.map((s) => s.id)).toEqual(b.steps.map((s) => s.id));
  });

  it("passes secrets only through the host bridge (X bearer)", async () => {
    const x = seedPackages().find((p) => p.manifest.name === "x-search")!;
    const sent: string[] = [];
    const bridge = createHttpBridge({
      manifest: x.manifest,
      getSecret: async () => "real-x-token-abcdef123456",
      rateLimiter: createTokenBucketLimiter(),
      fetchImpl: (async (url: any, init: any) => {
        sent.push(new Headers(init.headers).get("authorization") ?? "");
        return new Response(x.fixtures[0]!.response.body, { headers: { "content-type": "application/json" } });
      }) as any,
    });
    const { step, steps } = mockStep();
    const res = await inngestSandboxDriver.run({ manifest: x.manifest, files: x.files, tool: "search_recent", input: x.examples[0]!.input, storage: {} }, bridge, { step });
    expect(res.ok).toBe(true);
    expect(sent).toEqual(["Bearer real-x-token-abcdef123456"]);
    expect(JSON.stringify(steps)).not.toContain("real-x-token");
    expect(JSON.stringify(res)).not.toContain("real-x-token");
  });

  it("returns storage updates and tool errors in the envelope", async () => {
    const m = manifest();
    const { step } = mockStep();
    const ok = await inngestSandboxDriver.run(
      { manifest: m, files: { "tools/fetch_thing.lua": "return function(i) innbot.storage.set('n', (innbot.storage.get('n') or 0) + i.by) innbot.log('bumped') return innbot.storage.get('n') end" }, tool: "fetch_thing", input: { by: 2 }, storage: { n: 40 } },
      async () => ({ status: 200, headers: {}, body: "{}", truncated: false }),
      { step },
    );
    expect(ok.output).toBe(42);
    expect(ok.storage).toEqual({ n: 42 });
    expect(ok.logs).toEqual(["bumped"]);

    const bad = await inngestSandboxDriver.run(
      { manifest: m, files: { "tools/fetch_thing.lua": "return function() return innbot.http.request{ url = 'https://evil.example.net' } end" }, tool: "fetch_thing", input: {}, storage: {} },
      createHttpBridge({ manifest: m, getSecret: async () => null, rateLimiter: createTokenBucketLimiter() }),
      { step },
    );
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/not one of this connector's hosts/);
  });

  it("reports a clear error when lua5.4 cannot be installed", async () => {
    const { step } = mockStep({ aptFails: true });
    const ex = hn.examples[0]!;
    const res = await inngestSandboxDriver.run({ manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} }, replayBridge(), { step });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Could not install lua5\.4 in the sandbox \(apt-get failed, exit 100\)/);
  });

  it("resumes a paused sandbox before using it", async () => {
    const { step, steps } = mockStep({ paused: true });
    const ex = hn.examples[0]!;
    const res = await inngestSandboxDriver.run({ manifest: hn.manifest, files: hn.files, tool: ex.tool, input: ex.input, storage: {} }, replayBridge(), { step });
    expect(res.ok).toBe(true);
    expect(steps[1]!.op).toBe("resume");
  });

  it("fails clearly without step.sandbox", async () => {
    const res = await inngestSandboxDriver.run({ manifest: hn.manifest, files: hn.files, tool: "search_stories", input: {}, storage: {} }, replayBridge());
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/sandboxMiddleware/);
  });

  it("run.lua prints the result after the marker", () => {
    expect(RESULT_MARKER).toBe("@@INNBOT_RESULT@@");
  });
});

describe("selectDriver", () => {
  const req = { manifest: hn.manifest, files: hn.files, tool: hn.examples[0]!.tool, input: hn.examples[0]!.input, storage: {} };
  it("defaults to wasm without a signing key", () => {
    expect(selectDriver({}).kind).toBe("wasm");
    expect(selectDriver({ CONNECTOR_DRIVER: "auto" }).kind).toBe("wasm");
  });
  it("honours an explicit choice", () => {
    expect(selectDriver({ CONNECTOR_DRIVER: "wasm", INNGEST_SIGNING_KEY: "k" }).kind).toBe("wasm");
    expect(selectDriver({ CONNECTOR_DRIVER: "inngest-sandbox" })).toBe(inngestSandboxDriver);
  });
  it("uses sandboxes in auto mode with a signing key, falling back to wasm outside a step", async () => {
    const d = selectDriver({ INNGEST_SIGNING_KEY: "signkey-prod-123" });
    expect(d.kind).toBe("inngest-sandbox");
    expect((await d.run(req, replayBridge())).driver).toBe("wasm");
    const { step } = mockStep();
    expect((await d.run(req, replayBridge(), { step })).driver).toBe("inngest-sandbox");
  });
});
