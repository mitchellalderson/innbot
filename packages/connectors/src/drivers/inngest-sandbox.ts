import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import type { ConnectorDriver, ConnectorRunRequest, ConnectorRunResult, HttpBridge, SandboxStepContext, WatchRunRequest, WatchRunResult } from "../types";
import { harnessFiles, parseEnvelope } from "../harness";
import { hashPackage } from "../validate";
import { failure, luaTransport, preflight, readOnlyBridge, toRunResult, toWatchResult, watchAsRun, watchFailure, watchPreflight } from "./common";

/** The SDK pieces this driver needs. Defaults to `inngest/experimental`; tests may pass their own. */
export interface SandboxSdk {
  image: { inngest: (name: string) => unknown };
  /** For the `innbot-http` shim. Without it, HTTP goes through the plain HTTP_TOOL. */
  tool?: { shim: (name: string, options: { handle: (call: any) => any; stdin?: boolean; description?: string }) => unknown };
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
 * How connector HTTP leaves the sandbox: request JSON on stdin, response JSON on stdout, answered by
 * the host bridge (credentials never enter the sandbox).
 *
 * The `innbot-http` shim is the SDK's own design for this: its handler answers inline, so a request
 * is neither its own step nor stored in the run's state. A plain tool (HTTP_TOOL) is a memoized step
 * per request with the response saved in run state, which grows with every request and slows every
 * later step: a long digest stalled and its worker stopped responding.
 *
 * The published SDK (through 4.26.3-agents.25) links shims to an `inngest-tool` binary it never
 * uploads (toolRunner's `if (binary) {}` is empty), so we upload it ourselves, once per sandbox, to
 * the path the SDK links to. If the binary can't be found, HTTP falls back to HTTP_TOOL.
 */
export const SHIM_NAME = "innbot-http";
export const HTTP_TOOL = "innbot_http";

/** Where the SDK links shims: /inngest/tools/bin/inngest-tool-<sha256[0:12]> (its toolBinary.ts). */
const TOOL_BINARY_DIR = "/inngest/tools/bin";
const TOOL_BINARY_FILE = "sandbox-tool/dist/inngest-tool-linux-amd64";

/** The SDK's own inngest-tool binary, found the way the SDK finds it, gzipped for the upload. */
const findToolBinary = (): { path: string; gz: Uint8Array } | null => {
  try {
    let file = process.env.INNGEST_SANDBOX_TOOL || "";
    if (!file) {
      let dir = dirname(createRequire(import.meta.url).resolve("inngest"));
      for (;;) {
        if (existsSync(join(dir, TOOL_BINARY_FILE))) {
          file = join(dir, TOOL_BINARY_FILE);
          break;
        }
        const up = dirname(dir);
        if (up === dir) return null;
        dir = up;
      }
    }
    const raw = readFileSync(file);
    const sha = createHash("sha256").update(raw).digest("hex");
    return { path: `${TOOL_BINARY_DIR}/inngest-tool-${sha.slice(0, 12)}`, gz: new Uint8Array(gzipSync(raw, { level: 9 })) };
  } catch {
    return null;
  }
};
let toolBinary: ReturnType<typeof findToolBinary> | undefined;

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
  return { image: mod.image, tool: mod.tool };
}

/**
 * Runs a tool in an Inngest Sandbox. One sandbox per package hash (`innbot-<name>-<hash>`), reused
 * across calls: lua5.4 is installed once (apt-get), the harness and package files are written once,
 * and each call runs `lua5.4 run.lua <tool> <input> <storage>` with the `innbot-http` shim on PATH
 * (see SHIM_NAME). It hands each request to the host bridge, so credentials never enter the sandbox.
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

        // ---- One-time setup: lua5.4, the shim binary and the files, guarded by a ready marker
        const bin = sdk.tool?.shim ? (toolBinary ??= findToolBinary()) : null;
        const hasBin = bin ? ` && test -x ${bin.path}` : "";
        const check = await sb.commands.run(id("check"), ["sh", "-c", `mkdir -p ${root} && touch ${lastUsed(root)}; test -f ${dir}/.ready && command -v lua5.4 >/dev/null${hasBin}`], { timeout: "30s" });
        if (check.exitCode !== 0) {
          const install = await sb.commands.run(id("install-lua"), ["sh", "-c", `${INSTALL_LUA}\nmkdir -p ${dir}/tools ${dir}/lib ${dir}/watches ${dir}/calls`], { timeout: "5m" });
          if (install.exitCode !== 0) {
            const tail = String(install.stderr || install.stdout || "").trim().slice(-600);
            return failure(req, "inngest-sandbox", started, `Could not install lua5.4 in the sandbox (apt-get failed, exit ${install.exitCode}). ${tail}`.trim());
          }
          if (bin) {
            // The binary is per sandbox, not per package: another package may have put it there.
            const there = await sb.commands.run(id("bin-check"), ["sh", "-c", `test -x ${bin.path}`], { timeout: "30s" });
            if (there.exitCode !== 0) {
              const gz = `${root}/inngest-tool.gz`;
              await sb.files.write(id("write-inngest-tool"), { path: gz, data: bin.gz });
              const put = await sb.commands.run(
                id("install-inngest-tool"),
                ["sh", "-c", `SUDO=""; if [ "$(id -u)" != "0" ]; then SUDO="sudo -n"; fi; $SUDO mkdir -p ${TOOL_BINARY_DIR} && gunzip -c ${gz} | $SUDO tee ${bin.path}.tmp >/dev/null && $SUDO chmod 755 ${bin.path}.tmp && $SUDO mv ${bin.path}.tmp ${bin.path} && rm -f ${gz}`],
                { timeout: "60s" },
              );
              if (put.exitCode !== 0) {
                const tail = String(put.stderr || put.stdout || "").trim().slice(-600);
                return failure(req, "inngest-sandbox", started, `Could not install the sandbox's HTTP helper (exit ${put.exitCode}). ${tail}`.trim());
              }
            }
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

        // The shim answers inline (nothing stored); the plain tool is the fallback. Both answer with
        // the bridge's envelope, errors included, so neither throws.
        const via = bin
          ? {
              shims: [
                sdk.tool!.shim(SHIM_NAME, {
                  stdin: true,
                  description: "Sends one connector HTTP request (JSON on stdin) through the host. Credentials are attached outside the sandbox.",
                  handle: async ({ stdin, reply }: { stdin: string; reply: (code: number, out?: { stdout?: string; stderr?: string }) => unknown }) =>
                    reply(0, { stdout: await transport.call(stdin) }),
                }),
              ],
            }
          : { tools: { [HTTP_TOOL]: async (requestJson: unknown) => JSON.parse(await transport.call(String(requestJson ?? ""))) as unknown } };

        const res = await sb.commands.run(id(`${watch ? "watch" : "call"}-${req.tool}-${callId}`), ["sh", "-c", script], {
          cwd: dir,
          timeout: `${timeoutS + 10}s`,
          environment: {
            INNBOT_INPUT: inputJson,
            INNBOT_STORAGE: storageJson,
            INNBOT_DEADLINE_SECONDS: String(timeoutS),
            INNBOT_HTTP_CMD: bin ? SHIM_NAME : `inngest-tool --stdin ${HTTP_TOOL}`,
          },
          ...via,
          toolOptions: { toolTimeout: `${Math.min(timeoutS + 5, 300)}s`, maxCalls: 60 },
        });

        const env = parseEnvelope(String(res?.stdout ?? ""));
        if (!env) {
          const tail = String(res?.stderr ?? "").trim().slice(-600);
          return failure(req, "inngest-sandbox", started, `The tool produced no result (exit ${res?.exitCode}).${tail ? " " + tail : ""}`, [], transport.stats);
        }
        // On a replayed Inngest step the handler does not run again, so trust the envelope's count.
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
