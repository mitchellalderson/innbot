import { createHash } from "node:crypto";
import type { ConnectorDriver, ConnectorRunRequest, ConnectorRunResult, HttpBridge, SandboxStepContext, WatchRunRequest, WatchRunResult } from "../types";
import { harnessFiles, parseEnvelope } from "../harness";
import { hashPackage } from "../validate";
import { failure, luaTransport, preflight, readOnlyBridge, toRunResult, toWatchResult, watchAsRun, watchFailure, watchPreflight } from "./common";

/** The SDK pieces this driver needs. Defaults to `inngest/experimental`; tests may pass their own. */
export interface SandboxSdk {
  image: { inngest: (name: string) => unknown };
}

export interface InngestSandboxDriverOptions {
  sdk?: SandboxSdk;
  /** Sandbox size. Supported: 1, 2 or 4 vCPU with 1–4 GiB per vCPU. Default 1 vCPU / 1024 MB. */
  vcpu?: number;
  memoryMb?: number;
  /** Where packages live inside the sandbox. Default /tmp/innbot. */
  root?: string;
}

/**
 * The sandbox tool every connector HTTP request goes through: `inngest-tool --stdin innbot_http`,
 * request JSON in, response JSON out. A plain tool, not a `tool.shim` program: the published SDK
 * (through 4.26.3-agents.25) symlinks shims to an `inngest-tool` binary it never uploads, so a shim
 * is "not found" in the sandbox. The `inngest-tool` shell client is written by the SDK itself.
 */
export const HTTP_TOOL = "innbot_http";

/** Create was refused because the name is held: a parallel call's create, or an older sandbox of
 * that name that create can't hand back (paused after its hour of runtime, ending, or failed). */
const NAME_IN_USE = /already in use|name_taken/i;
/** Names tried in turn: `innbot-<c>-<h>`, then `-2`, `-3`, `-4`. */
const GENERATIONS = 4;
/** Creates per name. Between them a short durable sleep lets a parallel create finish. */
const TRIES_PER_NAME = 2;
const START_STATES = new Set(["PENDING", "STARTING"]);
const PAUSE_STATES = new Set(["PAUSING", "PAUSED", "RESUMING"]);
const NAME_PREFIX = "innbot-";
const LIST_PAGES = 4;
/** Touched by every check and call; the idle sweep reads its age. */
const lastUsed = (root: string) => `${root}/.last-used`;

/** The workspace's innbot sandboxes, as durable facades (up to LIST_PAGES × 250). */
async function listInnbotSandboxes(step: any, stepId: (page: number) => string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGES; page++) {
    const res = await step.sandbox.list(stepId(page), { limit: 250, ...(cursor ? { cursor } : {}) });
    out.push(...(res?.items ?? []));
    cursor = res?.page?.cursor;
    if (!res?.page?.hasMore || !cursor) break;
  }
  return out.filter((s) => String(s?.name ?? "").startsWith(NAME_PREFIX));
}

/** A sandbox ready for commands: running as is, waited for, or resumed. Null when it is ending. */
async function readySandbox(sb: any, stepId: string, id: (s: string) => string): Promise<any | null> {
  const status = String(sb?.status ?? "RUNNING");
  if (status === "RUNNING") return sb;
  if (START_STATES.has(status)) return (await sb.waitUntilRunning(id(`${stepId}-ready`))) ?? sb;
  if (PAUSE_STATES.has(status)) return (await sb.resume(id(`${stepId}-resume`))) ?? sb;
  return null; // TERMINATING, TERMINATED or FAILED
}

export interface PauseIdleOptions {
  /** Pause after this many minutes without a call. Default 5. */
  idleMinutes?: number;
  /** Must match the driver's root. Default /tmp/innbot. */
  root?: string;
}

/**
 * Pauses innbot sandboxes that are running but idle, so they stop spending their hour of active
 * runtime (paused time doesn't count; the next call's create resumes them). Sandboxes are shared by
 * parallel calls, so a sandbox is checked from inside first: no call in flight (`calls/*.in.json`)
 * and nothing used it for `idleMinutes`. Run it from a cron function with step.sandbox.
 */
export async function pauseIdleSandboxes(step: any, opts: PauseIdleOptions = {}): Promise<{ paused: string[]; busy: string[] }> {
  const root = opts.root ?? "/tmp/innbot";
  const minutes = Math.max(1, Math.floor(opts.idleMinutes ?? 5));
  const script = [
    `if ls ${root}/*/calls/*.in.json >/dev/null 2>&1; then echo busy; exit 0; fi`,
    `if [ -n "$(find ${lastUsed(root)} -mmin -${minutes} 2>/dev/null)" ]; then echo busy; else echo idle; fi`,
  ].join("\n");
  const running = (await listInnbotSandboxes(step, (p) => `list-${p}`)).filter((s) => s.status === "RUNNING");
  const paused: string[] = [];
  const busy: string[] = [];
  for (const sb of running) {
    try {
      const res = await sb.commands.run(`idle-${sb.id}`, ["sh", "-c", script], { timeout: "30s" });
      if (String(res?.stdout ?? "").trim() !== "idle") {
        busy.push(sb.name);
        continue;
      }
      await sb.pause(`pause-${sb.id}`);
      paused.push(sb.name);
    } catch {
      busy.push(sb.name); // it changed state under us; the next sweep looks again
    }
  }
  return { paused, busy };
}

// Parallel calls can share a fresh sandbox, so setup takes a lock: two apt-gets at once fail on
// apt's own lock.
const INSTALL_LUA = [
  "set -e",
  "if command -v flock >/dev/null 2>&1; then exec 9>/tmp/innbot-setup.lock; flock 9; fi",
  "if command -v lua5.4 >/dev/null 2>&1; then exit 0; fi",
  'SUDO=""; if [ "$(id -u)" != "0" ]; then SUDO="sudo -n"; fi',
  "export DEBIAN_FRONTEND=noninteractive",
  "$SUDO apt-get update -qq",
  "$SUDO apt-get install -y -qq --no-install-recommends lua5.4",
  "command -v lua5.4 >/dev/null 2>&1",
].join("\n");

const shortHash = (s: string, n = 12) => createHash("sha256").update(s).digest("hex").slice(0, n);
const HARNESS_HASH = shortHash(JSON.stringify(Object.entries(harnessFiles()).sort(([x], [y]) => x.localeCompare(y))), 16);

async function loadSdk(): Promise<SandboxSdk> {
  const mod: any = await import("inngest/experimental");
  return { image: mod.image };
}

/**
 * Runs a tool in an Inngest Sandbox. One sandbox per package hash (`innbot-<name>-<hash>`), reused
 * across calls: lua5.4 is installed once (apt-get), the harness and package files are written once,
 * and each call runs `lua5.4 run.lua <tool> <input> <storage>` with the `innbot_http` tool available.
 * The tool hands each request to the host bridge, so credentials never enter the sandbox.
 */
export function createInngestSandboxDriver(opts: InngestSandboxDriverOptions = {}): ConnectorDriver {
  const root = opts.root ?? "/tmp/innbot";
  let sdkPromise: Promise<SandboxSdk> | null = opts.sdk ? Promise.resolve(opts.sdk) : null;

  /** Runs a tool, or (watch) a watch shaped as a tool call: `run.lua --watch <name>`. */
  const exec = async (req: ConnectorRunRequest, bridge: HttpBridge, ctx: SandboxStepContext | undefined, watch: boolean): Promise<ConnectorRunResult> => {
      const started = Date.now();
      const refused = watch ? null : preflight(req);
      if (refused) return failure(req, "inngest-sandbox", started, refused);
      const step = ctx?.step;
      if (!step?.sandbox?.create) {
        return failure(req, "inngest-sandbox", started, "The sandbox driver needs an Inngest step with sandboxMiddleware() (step.sandbox).");
      }

      const sdk = await (sdkPromise ??= loadSdk());
      const transport = luaTransport(bridge);
      // The harness is part of the name: a sandbox set up with an older run.lua is never reused.
      const pkgHash = hashPackage(req.manifest, req.files).replace(/^sha256:/, "");
      const h = shortHash(`${pkgHash}\n${HARNESS_HASH}`, 16);
      const dir = `${root}/${h}`;
      const id = (s: string) => `connector-${req.manifest.name}-${h}-${s}`;
      const timeoutS = Math.ceil(req.manifest.limits.timeoutMs / 1000);

      // step.sandbox errors propagate: Inngest retries the safe ones and records the rest (docs:
      // "Let unexpected step.sandbox errors escape the function").
      {
        // ---- Sandbox, named per package hash so calls reuse it; the idle sweep pauses it between
        // uses. runningTimeout: false, so create hands back a paused or starting sandbox instead of
        // throwing "entered PAUSED before reaching RUNNING"; we resume it or wait for it here.
        // A parallel create still starting holds the name ("already in use", not retried by the
        // SDK): wait and create again. If the name stays taken, find that sandbox and resume it
        // (create may refuse a paused one); if it is ending, move on to the next name.
        const base = `${NAME_PREFIX}${req.manifest.name}-${h}`;
        const sleep = async (stepId: string, s: number) => {
          if (typeof step.sleep === "function") await step.sleep(id(stepId), `${s}s`);
          else await new Promise((r) => setTimeout(r, s * 1000));
        };
        let sb: any;
        create: for (let gen = 1; gen <= GENERATIONS; gen++) {
          const name = gen === 1 ? base : `${base}-${gen}`;
          const spec = { name, vcpu: opts.vcpu ?? 1, memoryMb: opts.memoryMb ?? 1024, from: sdk.image.inngest("base"), runningTimeout: false };
          for (let t = 0; t < TRIES_PER_NAME; t++) {
            const sid = gen === 1 && t === 0 ? "create" : `create-g${gen}-${t}`;
            try {
              const got = await step.sandbox.create(id(sid), spec);
              sb = await readySandbox(got, sid, id);
              if (sb) break create;
              continue create; // this name is spent
            } catch (e) {
              if (!NAME_IN_USE.test(String((e as Error)?.message ?? e))) throw e;
              if (t < TRIES_PER_NAME - 1) await sleep(`${sid}-wait`, t + 1);
            }
          }
          const held = (await listInnbotSandboxes(step, (p) => id(`find-g${gen}-${p}`))).find((s) => s.name === name);
          if (held) {
            sb = await readySandbox(held, `find-g${gen}`, id);
            if (sb) break create;
          }
        }
        if (!sb) return failure(req, "inngest-sandbox", started, `Could not get a sandbox for ${req.manifest.name}: every name was in use or ending.`);

        // ---- One-time setup: lua5.4 and the files, guarded by a ready marker
        const check = await sb.commands.run(id("check"), ["sh", "-c", `mkdir -p ${root} && touch ${lastUsed(root)}; test -f ${dir}/.ready && command -v lua5.4 >/dev/null`], { timeout: "30s" });
        if (check.exitCode !== 0) {
          const install = await sb.commands.run(id("install-lua"), ["sh", "-c", `${INSTALL_LUA}\nmkdir -p ${dir}/tools ${dir}/lib ${dir}/watches ${dir}/calls`], { timeout: "5m" });
          if (install.exitCode !== 0) {
            const tail = String(install.stderr || install.stdout || "").trim().slice(-600);
            return failure(req, "inngest-sandbox", started, `Could not install lua5.4 in the sandbox (apt-get failed, exit ${install.exitCode}). ${tail}`.trim());
          }
          const files: Record<string, string> = { ...harnessFiles(), ...req.files };
          for (const path of Object.keys(files).sort()) {
            await sb.files.write(id(`write-${path.replace(/[^a-z0-9]+/gi, "-")}`), { path: `${dir}/${path}`, data: files[path] });
          }
          await sb.commands.run(id("ready"), ["sh", "-c", `touch ${dir}/.ready`], { timeout: "30s" });
        }

        // ---- The call. Input and storage go in through the environment (kept out of the trace).
        const inputJson = JSON.stringify(req.input ?? {});
        const storageJson = JSON.stringify(req.storage ?? {});
        const callId = shortHash(`${watch ? "watch:" : ""}${req.tool}\n${inputJson}\n${storageJson}`);
        const inPath = `${dir}/calls/${callId}.in.json`;
        const stPath = `${dir}/calls/${callId}.storage.json`;
        // req.tool is validated against /^[a-z][a-z0-9_]{0,47}$/, so it is safe in the script.
        const script = [
          `cd ${dir}`,
          `printf '%s' "$INNBOT_INPUT" > ${inPath}`,
          `printf '%s' "$INNBOT_STORAGE" > ${stPath}`,
          `lua5.4 run.lua ${watch ? "--watch " : ""}${req.tool} ${inPath} ${stPath}`,
          `code=$?; rm -f ${inPath} ${stPath}; touch ${lastUsed(root)}; exit $code`,
        ].join("\n");

        // Answers with the bridge's envelope as an object (errors included), so it never throws.
        const httpTool = async (requestJson: unknown) => JSON.parse(await transport.call(String(requestJson ?? ""))) as unknown;

        const res = await sb.commands.run(id(`${watch ? "watch" : "call"}-${req.tool}-${callId}`), ["sh", "-c", script], {
          cwd: dir,
          timeout: `${timeoutS + 10}s`,
          environment: { INNBOT_INPUT: inputJson, INNBOT_STORAGE: storageJson, INNBOT_DEADLINE_SECONDS: String(timeoutS) },
          tools: { [HTTP_TOOL]: httpTool },
          toolOptions: { toolTimeout: `${Math.min(timeoutS + 5, 300)}s`, maxCalls: 60 },
        });

        const env = parseEnvelope(String(res?.stdout ?? ""));
        if (!env) {
          const tail = String(res?.stderr ?? "").trim().slice(-600);
          return failure(req, "inngest-sandbox", started, `The tool produced no result (exit ${res?.exitCode}).${tail ? " " + tail : ""}`, [], transport.stats);
        }
        // On a replayed Inngest step the tool does not run again, so trust the envelope's count.
        const stats = { calls: Math.max(transport.stats.calls, env.httpCalls), replayed: transport.stats.replayed };
        return toRunResult(env, req, "inngest-sandbox", started, stats);
      }
  };
  return {
    kind: "inngest-sandbox",
    run: (req, bridge, ctx) => exec(req, bridge, ctx, false),
    async runWatch(req: WatchRunRequest, bridge: HttpBridge, ctx?: SandboxStepContext): Promise<WatchRunResult> {
      const refused = watchPreflight(req);
      if (refused) return watchFailure(req, "inngest-sandbox", Date.now(), refused);
      return toWatchResult(await exec(watchAsRun(req), readOnlyBridge(bridge), ctx, true), req);
    },
  };
}

export const inngestSandboxDriver: ConnectorDriver = createInngestSandboxDriver();
