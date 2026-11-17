import { LuaFactory, LuaLibraries, type LuaEngine } from "wasmoon";
import type { ConnectorDriver, ConnectorRunRequest, ConnectorRunResult, HttpBridge, WatchRunRequest, WatchRunResult } from "../types";
import { harnessFiles, normaliseEnvelope } from "../harness";
import { failure, luaTransport, preflight, readOnlyBridge, toRunResult, toWatchResult, watchAsRun, watchFailure, watchPreflight } from "./common";

let factory: LuaFactory | null = null;
const getFactory = () => (factory ??= new LuaFactory());

/** Floor for the Lua heap so the harness itself always fits. */
const MIN_MEMORY_BYTES = 8 * 1024 * 1024;

// Runs inside a fresh Lua state. Harness sources and the request arrive as globals; the HTTP
// transport is a JS async function awaited from Lua. Returns the envelope as JSON text.
const BOOT = `
local sources = { json = __src_json, innbot = __src_innbot }
local loaded = {}
local _load = load
require = function(name)
  if loaded[name] ~= nil then return loaded[name] end
  local src = sources[name]
  if not src then error("module '" .. tostring(name) .. "' not found", 2) end
  local chunk = assert(_load(src, "=" .. name .. ".lua", "t"))
  local v = chunk()
  loaded[name] = v == nil and true or v
  return loaded[name]
end
local json = require("json")
local innbot = require("innbot")

-- Strip what tools must never reach, even by accident (innbot captured what it needs).
dofile, loadfile = nil, nil
if os then os = { time = os.time, clock = os.clock, date = os.date } end
debug = nil
io = nil
package = nil

local http, now, deadline = __innbot_http, __innbot_now, __innbot_deadline
local libs = __innbot_libs
local env = innbot._run({
  tool = __innbot_tool,
  watch = __innbot_watch,
  source = __innbot_source,
  input = json.decode(__innbot_input, true),
  storage = json.decode(__innbot_storage, true),
  transport = function(req) return http(req):await() end,
  read_lib = function(name) return libs[name] end,
  check = function()
    if now() > deadline then error("Tool ran out of time", 0) end
  end,
})
return json.encode(env)
`;

export interface WasmDriverOptions {
  /** Hard cap regardless of the manifest. Default 120s. */
  maxTimeoutMs?: number;
}

export function createWasmDriver(opts: WasmDriverOptions = {}): ConnectorDriver {
  /** Runs a tool, or (watch) a watch shaped as a tool call with input { state, params }. */
  const exec = async (req: ConnectorRunRequest, bridge: HttpBridge, watch: boolean): Promise<ConnectorRunResult> => {
      const started = Date.now();
      const refused = watch ? null : preflight(req);
      if (refused) return failure(req, "wasm", started, refused);

      const timeoutMs = Math.min(req.manifest.limits.timeoutMs, opts.maxTimeoutMs ?? 120_000);
      const memoryBytes = Math.max(req.manifest.limits.memoryMb * 1024 * 1024, MIN_MEMORY_BYTES);
      const transport = luaTransport(bridge);
      const h = harnessFiles();

      let engine: LuaEngine | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let running: Promise<unknown> | null = null;
      try {
        engine = await getFactory().createEngine({ openStandardLibs: false, traceAllocations: true, injectObjects: false });
        const g = engine.global;
        for (const lib of [LuaLibraries.Base, LuaLibraries.Coroutine, LuaLibraries.Table, LuaLibraries.String, LuaLibraries.UTF8, LuaLibraries.Math, LuaLibraries.OS, LuaLibraries.Debug]) {
          g.loadLibrary(lib);
        }
        const libs: Record<string, string> = {};
        for (const [path, src] of Object.entries(req.files)) {
          const m = /^lib\/([a-z][a-z0-9_]*)\.lua$/.exec(path);
          if (m) libs[m[1]!] = src;
        }
        g.set("__src_json", h["json.lua"]);
        g.set("__src_innbot", h["innbot.lua"]);
        g.set("__innbot_tool", req.tool);
        g.set("__innbot_watch", watch);
        g.set("__innbot_source", req.files[`${watch ? "watches" : "tools"}/${req.tool}.lua`]);
        g.set("__innbot_input", JSON.stringify(req.input ?? {}));
        g.set("__innbot_storage", JSON.stringify(req.storage ?? {}));
        g.set("__innbot_libs", libs);
        g.set("__innbot_http", (json: string) => transport.call(json));
        g.set("__innbot_now", () => Date.now());
        g.set("__innbot_deadline", started + timeoutMs);
        g.setMemoryMax(memoryBytes);

        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Tool ran out of time (${timeoutMs / 1000}s)`)), timeoutMs + 250);
        });
        running = engine.doString(BOOT);
        const out = await Promise.race([running, timeout]);
        running = null;
        if (typeof out !== "string") return failure(req, "wasm", started, "Tool returned no result", [], transport.stats);
        return toRunResult(normaliseEnvelope(JSON.parse(out)), req, "wasm", started, transport.stats);
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        const friendly = /not enough memory/i.test(msg) ? `Tool went over its memory limit (${req.manifest.limits.memoryMb} MB)` : msg;
        return failure(req, "wasm", started, friendly, [], transport.stats);
      } finally {
        if (timer) clearTimeout(timer);
        const close = () => {
          try {
            engine?.global.close();
          } catch {
            /* already closed */
          }
        };
        // A run that timed out mid-await may still resume; close its state only once it settles.
        if (running) running.then(close, close);
        else close();
      }
  };
  return {
    kind: "wasm",
    run: (req, bridge) => exec(req, bridge, false),
    async runWatch(req: WatchRunRequest, bridge: HttpBridge): Promise<WatchRunResult> {
      const refused = watchPreflight(req);
      if (refused) return watchFailure(req, "wasm", Date.now(), refused);
      return toWatchResult(await exec(watchAsRun(req), readOnlyBridge(bridge), true), req);
    },
  };
}

/** Local driver: wasmoon (Lua 5.4 in WASM), fresh state per call, no io/os/files. */
export const wasmDriver: ConnectorDriver = createWasmDriver();
