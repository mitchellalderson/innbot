#!/usr/bin/env node
// End-to-end smoke test (pnpm smoke). Starts the Inngest Dev Server and the innbot server on free
// ports with a scratch DATA_DIR and a mock OpenAI-compatible model, then checks: a message gets a
// stored answer, a tool call runs, a hand-off reports back, a message sent mid-run is answered, a
// routine "run now" completes, a failed run says so, and Stop stops a run.
// Needs the inngest-cli (cached by `npx inngest-cli`, or INNGEST_CLI=/path/to/inngest). No model keys.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startMockModel } from "./mock-model.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BUDGET = 115_000;
/** Agent threads need a Dev Server with Inngest objects. Keep in step with MIN_DEV_SERVER in worker.ts. */
const MIN_CLI = "1.58.0";
const DEADLINE = Date.now() + BUDGET;
const children = [];
let mock;
const log = (...a) => console.log("[smoke]", ...a);

const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.unref();
    s.on("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const until = async (what, fn, ms = 30_000) => {
  const end = Math.min(Date.now() + ms, DEADLINE);
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
};

/** The inngest-cli binary: INNGEST_CLI, else a new enough one npx already cached, else npx (may download). */
const inngestCli = () => {
  if (process.env.INNGEST_CLI) return { cmd: process.env.INNGEST_CLI, pre: [] };
  const npx = join(homedir(), ".npm", "_npx");
  if (existsSync(npx)) {
    for (const d of readdirSync(npx)) {
      const pkg = join(npx, d, "node_modules", "inngest-cli");
      const bin = join(pkg, "bin", "inngest");
      if (!existsSync(bin)) continue;
      const { version } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
      if (version.localeCompare(MIN_CLI, undefined, { numeric: true }) >= 0) return { cmd: bin, pre: [] };
    }
  }
  return { cmd: "npx", pre: ["--yes", "inngest-cli@latest"] };
};

const start = (name, cmd, args, env, ready) =>
  new Promise((ok, fail) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let out = "";
    const onData = (b) => {
      out += b.toString();
      if (process.env.SMOKE_VERBOSE) process.stdout.write(`[${name}] ${b}`);
      if (ready(out)) ok(child);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => fail(new Error(`${name} exited (${code}):\n${out.slice(-2000)}`)));
    setTimeout(() => fail(new Error(`${name} didn't start:\n${out.slice(-2000)}`)), 60_000).unref();
  });

let shuttingDown = false;
const cleanup = (dataDir) => {
  shuttingDown = true;
  for (const c of children) {
    try {
      process.kill(-c.pid, "SIGTERM");
    } catch {}
  }
  mock?.server.closeAllConnections?.();
  mock?.server.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
};

const main = async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "innbot-smoke-"));
  try {
    const [serverPort, devPort, gwPort, gwGrpc, execGrpc] = await Promise.all([freePort(), freePort(), freePort(), freePort(), freePort()]);
    mock = await startMockModel();
    log(`mock model :${mock.port}, dev server :${devPort}, server :${serverPort}, data ${dataDir}`);

    const cli = inngestCli();
    // Not awaited: it's ready when its API answers (checked below).
    start(
      "inngest",
      cli.cmd,
      [...cli.pre, "dev", "--no-discovery", "--port", String(devPort), "--connect-gateway-port", String(gwPort), "--connect-gateway-grpc-port", String(gwGrpc), "--connect-executor-grpc-port", String(execGrpc)],
      {},
      () => false,
    ).catch((e) => {
      if (!shuttingDown && !e.message.includes("didn't start")) console.error("[smoke]", e.message);
    });
    await until("the Dev Server", async () => (await fetch(`http://127.0.0.1:${devPort}/`)).ok);

    const devUrl = `http://127.0.0.1:${devPort}`;
    const serverEnv = {
      SERVER_PORT: String(serverPort),
      PUBLIC_URL: `http://localhost:${serverPort}`,
      DATA_DIR: dataDir,
      DATABASE_URL: "",
      AUTH_MODE: "none",
      INNGEST_DEV: devUrl,
      INNGEST_BASE_URL: devUrl,
      INNGEST_SIGNING_KEY: "",
      INNGEST_EVENT_KEY: "",
      INNBOT_WORKSPACE_ID: `smoke-${serverPort}`,
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      CLERK_SECRET_KEY: "",
      CONNECTOR_DRIVER: "wasm",
      SECRETS_KEY: "smoke-secrets-key-smoke-secrets-key",
    };
    const serverUp = start("server", "pnpm", ["--dir", "apps/server", "exec", "tsx", "src/index.ts"], serverEnv, (out) => out.includes("Inngest Connect worker connected"));
    serverUp.catch((e) => {
      if (shuttingDown) return;
      console.error("[smoke] FAILED:", e.message);
      cleanup(dataDir);
      process.exit(1);
    });
    const api = async (method, path, body) => {
      const res = await fetch(`http://localhost:${serverPort}/api${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
      return json;
    };
    await until("the server", () => api("GET", "/bootstrap"), 60_000);
    // The worker connects in the background; functions are synced once it has.
    await serverUp; // "Inngest Connect worker connected"
    await sleep(1000); // let the Dev Server sync the worker's functions

    log("connecting the mock model");
    const saved = await api("POST", "/providers", { kind: "openai_compatible", label: "Mock", baseUrl: `http://127.0.0.1:${mock.port}/v1`, apiKey: "smoke" });
    if (!saved.ok) throw new Error(`provider: ${saved.message}`);
    await api("PATCH", "/settings", { defaultModel: "mock:smoke-model", fastModel: "mock:smoke-model", quietHours: { start: "00:00", end: "00:00" } });
    const boot = await api("GET", "/bootstrap");
    const home = boot.channels.find((c) => c.id === boot.homeChannelId);
    if (!home) throw new Error("no Home channel");

    let lastLine = "";
    const runDone = (runId, status = "completed") =>
      until(`run ${runId} to be ${status}`, async () => {
        const d = await api("GET", `/runs/${runId}`);
        if (d.run.status === "failed") throw new Error(`run failed: ${d.run.error}`);
        const line = `run ${runId}: ${d.run.status} ${d.run.phase} ${d.run.phaseDetail ?? ""}`;
        if (process.env.SMOKE_VERBOSE && line !== lastLine) log((lastLine = line));
        return d.run.status === status ? d : null;
      }, 45_000);
    const send = async (text) => {
      const r = await api("POST", `/channels/${home.id}/messages`, { text, clientId: `smoke-${Date.now()}-${Math.random()}` });
      const runId = r.startedRuns[0] ?? null;
      if (runId) return runId;
      // Folded into a run that was already going (e.g. the welcome): wait for Home to be free and retry.
      await until("Home to be free", async () => !(await api("GET", `/channels/${home.id}/timeline`)).activeRuns.length);
      return send(text);
    };
    const postFor = (runId) =>
      until(`the stored answer of ${runId}`, async () => (await api("GET", `/channels/${home.id}/timeline`)).posts.find((p) => p.runId === runId && p.kind === "agent"));

    // Let any welcome run finish first, so the checks below each get their own run.
    await until("Home to be quiet", async () => !(await api("GET", `/channels/${home.id}/timeline`)).activeRuns.length, 30_000);

    log("1/7 message → stored answer");
    const r1 = await send("smoke: hello");
    await runDone(r1);
    const p1 = await postFor(r1);
    if (!p1.text.includes("Smoke answer")) throw new Error(`unexpected answer: ${p1.text}`);

    log("2/7 tool call");
    const r2 = await send("smoke: use a tool");
    const d2 = await runDone(r2);
    const call = d2.toolCalls.find((t) => t.tool === "memory_search" || t.name === "memory_search");
    if (!call) throw new Error(`no memory_search call recorded: ${JSON.stringify(d2.toolCalls)}`);
    const p2 = await postFor(r2);
    if (!p2.text.includes("the tool ran")) throw new Error(`unexpected answer: ${p2.text}`);

    log("3/7 hand-off");
    const r5 = await send("smoke: hand off");
    const d5 = await runDone(r5);
    const handOff = d5.toolCalls.find((t) => t.name === "delegate");
    if (!handOff?.output?.includes("Smoke child report")) throw new Error(`the hand-off didn't report back: ${JSON.stringify(d5.toolCalls)}`);

    log("4/7 message sent mid-run");
    const r6 = await send("smoke: slow");
    await until("the slow model call", async () => mock.calls.some((c) => c.reply.content === "Smoke: slow answer."));
    const { startedRuns } = await api("POST", `/channels/${home.id}/messages`, { text: "smoke: one more thing", clientId: `smoke-mid-${Date.now()}` });
    for (const id of [r6, ...startedRuns]) await runDone(id);
    if (!mock.calls.some((c) => c.said.includes("smoke: one more thing"))) throw new Error("the model never saw the message sent mid-run");

    const offered = mock.calls.flatMap((c) => c.tools).filter((t) => ["wake", "cancel_wake", "request_input"].includes(t));
    if (offered.length) throw new Error(`the model was offered SDK tools we turn off: ${[...new Set(offered)].join(", ")}`);

    log("5/7 routine run now");
    const { routine } = await api("POST", "/routines", {
      agentId: home.agentId,
      name: "Smoke routine",
      prompt: "Say something short.",
      trigger: { type: "repeating", cron: "0 9 * * 1", timezone: "UTC" },
      postToChannelId: home.id,
      urgent: true,
    });
    const { runId: r3 } = await api("POST", `/routines/${routine.id}/run`);
    await runDone(r3);
    await until("the routine's last run", async () => (await api("GET", "/routines")).find((r) => r.id === routine.id)?.lastRun);

    log("6/7 a failed run");
    const r7 = await send("smoke: fail");
    await until(`run ${r7} to fail`, async () => (await api("GET", `/runs/${r7}`)).run.status === "failed", 90_000);
    const failedPost = await until("the failure note", async () => (await api("GET", `/channels/${home.id}/timeline`)).posts.find((p) => p.runId === r7 && p.text.startsWith("Failed:")));
    if (!failedPost) throw new Error("the failed run left no note");

    log("7/7 Stop");
    const r4 = await send("smoke: hold");
    // Stop while the model call is in flight.
    await until("the held model call", async () => mock.calls.some((c) => c.reply.content === "Smoke: held answer."));
    await api("POST", `/runs/${r4}/stop`);
    await runDone(r4, "stopped");
    await sleep(2000);
    const after = await api("GET", `/runs/${r4}`);
    if (after.run.status !== "stopped") throw new Error(`stopped run flipped to ${after.run.status}`);
    const timeline = await api("GET", `/channels/${home.id}/timeline`);
    if (timeline.posts.some((p) => p.runId === r4 && p.kind === "agent")) throw new Error("a stopped run posted an answer");

    log(`passed in ${Math.round((Date.now() - (DEADLINE - BUDGET)) / 1000)}s (${mock.calls.length} model calls)`);
  } catch (err) {
    if (!process.env.SMOKE_KEEP) cleanup(dataDir);
    throw err;
  }
  cleanup(dataDir);
};

main().then(
  () => process.exit(0),
  (err) => {
    console.error("[smoke] FAILED:", err.message);
    if (process.env.SMOKE_KEEP) {
      console.error("[smoke] SMOKE_KEEP: leaving everything running; Ctrl-C to stop");
      return;
    }
    cleanup();
    process.exit(1);
  },
);
