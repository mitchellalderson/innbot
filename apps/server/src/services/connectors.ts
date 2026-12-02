// Server side of Lua connectors (spec §3). Calls @innbot/connectors through its types.ts contract.
// Until that package ships its runtime, a stub driver returns "connectors runtime not installed".
import { and, desc, eq, sql } from "drizzle-orm";
import * as connectorsPkg from "@innbot/connectors";
import type { BridgeResponse, ConnectorDriver, ConnectorRunResult, HttpBridge, BridgeOptions, SandboxStepContext, WatchRunResult } from "@innbot/connectors";
import { ConnectorManifest, EV, type ActivationPlan, type ConnectorPackage, type ConnectorTestResult, type ConnectorTestRun } from "@innbot/shared";
import { send } from "../inngest/client";
import { eventActor } from "../lib/tenant";
import { db, schema } from "../db/client";
import { inWs, tenant } from "../db/scope";
import { canonical, redact, sha256 } from "../lib/crypto";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { env } from "../env";
import { allSecretValues, readSecret } from "./secrets";
import { getUserToken } from "./connectorOAuth";
import { COMPOSIO_KEY_NAME, composioUserId, scopeComposioRequest, sharedComposioOn } from "./sharedComposio";
import { actor } from "../lib/tenant";

type Runtime = {
  validatePackage?: (...args: unknown[]) => unknown;
  hashPackage?: (...args: unknown[]) => unknown;
  createHttpBridge?: (opts: BridgeOptions) => HttpBridge;
  wasmDriver?: ConnectorDriver;
  inngestSandboxDriver?: ConnectorDriver;
  pauseIdleSandboxes?: (step: unknown, opts?: { idleMinutes?: number }) => Promise<{ paused: string[]; busy: string[] }>;
  selectDriver?: (env: Record<string, string | undefined>) => ConnectorDriver;
  seedPackages?: () => { manifest: unknown; files: Record<string, string> }[];
};
const rt = connectorsPkg as unknown as Runtime;

export const runtimeInstalled = () => !!(rt.selectDriver || rt.wasmDriver || rt.inngestSandboxDriver);

export const driverKind = (): "inngest-sandbox" | "wasm" => {
  if (env.sandboxOnly) return "inngest-sandbox";
  if (env.connectorDriver === "wasm") return "wasm";
  if (env.connectorDriver === "inngest-sandbox") return "inngest-sandbox";
  return env.signingKey && rt.inngestSandboxDriver ? "inngest-sandbox" : "wasm";
};

const stubDriver = (kind: "inngest-sandbox" | "wasm"): ConnectorDriver => ({
  kind,
  run: async (): Promise<ConnectorRunResult> => ({
    ok: false,
    output: null,
    error: "The connectors runtime is not installed on this server yet.",
    logs: [],
    storage: {},
    driver: kind,
    durationMs: 0,
  }),
});

/** Pause connector sandboxes nobody has used for a while (they keep their hour of runtime). */
export const pauseIdleConnectorSandboxes = async (step: unknown) =>
  rt.pauseIdleSandboxes ? rt.pauseIdleSandboxes(step, { idleMinutes: 5 }) : { paused: [], busy: [] };

export const getDriver = (): ConnectorDriver => {
  if (env.sandboxOnly) return rt.inngestSandboxDriver ?? stubDriver("inngest-sandbox");
  if (rt.selectDriver) return rt.selectDriver(process.env);
  const kind = driverKind();
  const d = kind === "inngest-sandbox" ? rt.inngestSandboxDriver : rt.wasmDriver;
  return d ?? stubDriver(kind);
};

/** Sandboxes need an Inngest step. Without one: WASM on the Dev Server, refused on Cloud. */
const pickDriver = (sandbox: SandboxStepContext | undefined): ConnectorDriver | null => {
  const driver = getDriver();
  if (driver.kind !== "inngest-sandbox" || sandbox) return driver;
  if (env.sandboxOnly) return null;
  return rt.wasmDriver ?? driver;
};
export const NO_SANDBOX = "On Inngest Cloud, connectors run only in an Inngest Sandbox, and this call didn't come from an Inngest run.";

export interface Validation {
  ok: boolean;
  errors: { path: string; message: string }[];
  hash: string | null;
  manifest: ConnectorManifest | null;
}

/** Content + reach hash: what the user approves (§3.2). */
export const hashOf = (manifest: unknown, files: Record<string, string>): string => {
  if (rt.hashPackage) {
    try {
      const h = rt.hashPackage(manifest, files);
      if (typeof h === "string") return h;
    } catch {
      /* fall through */
    }
  }
  return sha256(canonical({ manifest, files }));
};

export const validate = (manifest: unknown, files: Record<string, string>): Validation => {
  if (rt.validatePackage) {
    try {
      const r = rt.validatePackage(manifest, files) as Partial<Validation> & { ok?: boolean };
      if (r && typeof r.ok === "boolean") {
        const m = ConnectorManifest.safeParse(r.manifest ?? manifest);
        return { ok: r.ok && m.success, errors: r.errors ?? [], hash: r.ok ? r.hash ?? hashOf(manifest, files) : null, manifest: m.success ? m.data : null };
      }
    } catch (err) {
      return { ok: false, errors: [{ path: "", message: String((err as Error).message) }], hash: null, manifest: null };
    }
  }
  const parsed = ConnectorManifest.safeParse(manifest);
  const errors: Validation["errors"] = parsed.success ? [] : parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  if (parsed.success) {
    for (const h of parsed.data.hosts) {
      if (h.includes("*") || !/^[a-z0-9.-]+(\/[^\s]*)?$/i.test(h)) errors.push({ path: "hosts", message: `"${h}" must be an exact host, no wildcards.` });
    }
    for (const t of parsed.data.tools) {
      if (!files[`tools/${t.name}.lua`]) errors.push({ path: `files.tools/${t.name}.lua`, message: "Missing tool source." });
    }
    for (const [path, src] of Object.entries(files)) {
      if (/(api[_-]?key|token|secret)\s*=\s*["'][^"']{8,}/i.test(src)) errors.push({ path, message: "Looks like a credential in the source. Declare it as a credential instead." });
    }
  }
  const ok = errors.length === 0;
  return { ok, errors, hash: ok ? hashOf(manifest, files) : null, manifest: parsed.success ? parsed.data : null };
};

export const toConnector = async (row: typeof schema.connectorPackages.$inferSelect): Promise<ConnectorPackage> => {
  const hash = row.draftHash ?? row.activeHash;
  const [ver] = hash
    ? await db().select().from(schema.connectorVersions).where(inWs(schema.connectorVersions, eq(schema.connectorVersions.packageId, row.id), eq(schema.connectorVersions.hash, hash)))
    : [];
  const manifest = ver?.manifest ?? emptyManifest(row.name);
  return {
    id: row.id,
    name: row.name,
    title: manifest.title,
    description: manifest.description,
    status: row.status,
    activeHash: row.activeHash,
    draftHash: row.draftHash,
    manifest,
    files: ver?.files ?? {},
    accounts: row.accounts,
    lastDriver: row.lastDriver,
    builtin: row.builtin,
    createdByAgentId: row.createdByAgentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
};

const emptyManifest = (name: string): ConnectorManifest => ({
  name,
  title: name,
  description: "",
  hosts: ["example.com"],
  credentials: [],
  rateLimit: { requests: 1, perSeconds: 1 },
  limits: { timeoutMs: 10_000, memoryMb: 64, maxResponseBytes: 1_000_000 },
  tools: [],
  watches: [],
});

export const getPackageRow = async (idOrName: string) => {
  const d = db();
  const [byId] = await d.select().from(schema.connectorPackages).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, idOrName)));
  if (byId) return byId;
  const [byName] = await d.select().from(schema.connectorPackages).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.name, idOrName)));
  return byName ?? null;
};

export const getVersion = async (packageId: string, hash: string) => {
  const [v] = await db().select().from(schema.connectorVersions).where(inWs(schema.connectorVersions, eq(schema.connectorVersions.packageId, packageId), eq(schema.connectorVersions.hash, hash)));
  return v ?? null;
};

/** Saves a draft. Creates the package if `id` is new (id may be "new" or a name). */
export const saveDraft = async (idOrName: string, manifest: unknown, files: Record<string, string>, createdByAgentId: string | null) => {
  const v = validate(manifest, files);
  if (!v.ok || !v.hash || !v.manifest) return { validation: v, packageId: null };
  const d = db();
  let pkg = idOrName === "new" ? null : await getPackageRow(idOrName);
  if (!pkg) pkg = await getPackageRow(v.manifest.name);
  if (!pkg) {
    const [row] = await d
      .insert(schema.connectorPackages)
      .values({ ...tenant(), id: newId("pkg"), name: v.manifest.name, createdByAgentId, accounts: [{ id: "default", label: "Default", isDefault: true }] })
      .returning();
    pkg = row!;
  }
  await d.insert(schema.connectorVersions).values({ ...tenant(), packageId: pkg.id, hash: v.hash, manifest: v.manifest, files }).onConflictDoNothing();
  const status = pkg.activeHash && pkg.activeHash !== v.hash ? "needs_reapproval" : pkg.activeHash === v.hash ? "active" : "draft";
  await d.update(schema.connectorPackages).set({ draftHash: v.hash, status, updatedAt: new Date() }).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, pkg.id)));
  return { validation: v, packageId: pkg.id };
};

export const activationPlan = async (packageId: string): Promise<ActivationPlan | null> => {
  const pkg = await getPackageRow(packageId);
  if (!pkg) return null;
  const hash = pkg.draftHash ?? pkg.activeHash;
  if (!hash) return null;
  const v = await getVersion(pkg.id, hash);
  if (!v) return null;
  const prev = pkg.activeHash && pkg.activeHash !== hash ? await getVersion(pkg.id, pkg.activeHash) : null;
  const tests = await db()
    .select()
    .from(schema.connectorTestRuns)
    .where(inWs(schema.connectorTestRuns, and(eq(schema.connectorTestRuns.packageId, pkg.id), eq(schema.connectorTestRuns.hash, hash), eq(schema.connectorTestRuns.finished, true))))
    .orderBy(desc(schema.connectorTestRuns.createdAt))
    .limit(20);
  const reach: string[] = [];
  if (prev) {
    for (const h of v.manifest.hosts) if (!prev.manifest.hosts.includes(h)) reach.push(`New host: ${h}`);
    for (const h of prev.manifest.hosts) if (!v.manifest.hosts.includes(h)) reach.push(`Removed host: ${h}`);
    for (const c of v.manifest.credentials) if (!prev.manifest.credentials.some((p) => p.name === c.name)) reach.push(`New credential: ${c.name}`);
    for (const t of v.manifest.tools) {
      const old = prev.manifest.tools.find((p) => p.name === t.name);
      if (!old) reach.push(`New tool: ${t.name} (${t.effect})`);
      else if (old.effect !== t.effect) reach.push(`${t.name}: ${old.effect} → ${t.effect}`);
    }
  }
  return {
    packageId: pkg.id,
    hash,
    hosts: v.manifest.hosts,
    credentials: v.manifest.credentials.map((c) => c.name),
    rateLimit: `${v.manifest.rateLimit.requests} requests per ${v.manifest.rateLimit.perSeconds}s`,
    tools: v.manifest.tools.map((t) => ({ name: t.name, effect: t.effect, untrusted: t.untrusted, movesMoney: t.movesMoney })),
    reachChanges: reach,
    signIns: v.manifest.credentials.flatMap((c) => {
      if (c.attach.type !== "oauth" || c.attach.grant === "client_credentials") return [];
      try {
        return [{ credential: c.name, at: new URL(c.attach.authorizeUrl).host }];
      } catch {
        return [{ credential: c.name, at: c.attach.authorizeUrl }];
      }
    }),
    tests: tests.map(toTestRun),
    untestedTools: v.manifest.tools.filter((t) => !tests.some((r) => r.tool === t.name)).map((t) => t.name),
  };
};

const toTestRun = (r: typeof schema.connectorTestRuns.$inferSelect): ConnectorTestRun => ({
  id: r.id,
  tool: r.tool,
  input: r.input,
  ok: r.ok,
  output: r.output,
  logs: r.logs,
  calls: r.calls,
  driver: r.driver,
  replayed: r.replayed,
  durationMs: r.durationMs,
  by: r.by,
  createdAt: r.createdAt.toISOString(),
});

/** Activation binds to exactly the hash shown (§3.2). User only, every time. */
export const activate = async (packageId: string, hash: string) => {
  const pkg = await getPackageRow(packageId);
  if (!pkg) throw new Error("Connector not found");
  if (pkg.draftHash !== hash && pkg.activeHash !== hash) throw new Error("This version changed since you saw it. Review it again.");
  if (!(await getVersion(pkg.id, hash))) throw new Error("Version not found");
  const [row] = await db()
    .update(schema.connectorPackages)
    .set({ activeHash: hash, draftHash: null, status: "active", updatedAt: new Date() })
    .where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, pkg.id)))
    .returning();
  await appendLedger({ kind: "activation", summary: `Activated connector ${pkg.name}`, actor: "user", ref: { type: "connector", id: pkg.id }, data: { hash } });
  return row!;
};

// ---------- Running a tool ----------

const memLimiter = new Map<string, number[]>();
const rateLimiter = {
  take: async (key: string, requests: number, perSeconds: number) => {
    for (;;) {
      const now = Date.now();
      const times = (memLimiter.get(key) ?? []).filter((t) => t > now - perSeconds * 1000);
      if (times.length < requests) {
        times.push(now);
        memLimiter.set(key, times);
        return;
      }
      await new Promise((r) => setTimeout(r, Math.max(50, times[0]! + perSeconds * 1000 - now)));
    }
  },
};

const recorder = (packageId: string, mode: "record" | "replay" | "off") => ({
  mode,
  get: async (key: string) => {
    const [r] = await db().select().from(schema.connectorRecordings).where(inWs(schema.connectorRecordings, eq(schema.connectorRecordings.key, `${packageId}:${key}`)));
    return (r?.response as BridgeResponse | undefined) ?? null;
  },
  put: async (key: string, res: BridgeResponse) => {
    await db()
      .insert(schema.connectorRecordings)
      .values({ ...tenant(), key: `${packageId}:${key}`, packageId, response: res })
      .onConflictDoNothing();
  },
});

/** Recorded failures from before only successes were recorded: replaying them hid fixes. Boot-time, once per row. */
export const dropFailedRecordings = async () => {
  const t = schema.connectorRecordings;
  const gone = await db().delete(t).where(sql`coalesce((${t.response}->>'status')::int, 0) >= 400`).returning({ key: t.key });
  return gone.length;
};

const TEST_OUTPUT_MAX = 20_000;
const redactDeep = (x: unknown, secrets: { name: string; value: string }[]) => JSON.parse(redact(JSON.stringify(x ?? null), secrets));

/** Runs one connector tool. Credentials attach host-side; output is redacted. */
export const runConnectorTool = async (opts: {
  packageId: string;
  hash: string;
  tool: string;
  input: unknown;
  account?: string;
  mode: "call" | "test";
  sandbox?: SandboxStepContext;
  /** Tests: who ran it, shown on the activation card ("You" or the agent's name). */
  by?: string;
  /** Tests: the row id to record under (the API waits on it). */
  testRunId?: string;
}): Promise<ConnectorRunResult & { replayed: boolean }> => {
  const pkg = await getPackageRow(opts.packageId);
  const v = pkg ? await getVersion(pkg.id, opts.hash) : null;
  if (!pkg || !v) throw new Error("Connector version not found");
  const driver = pickDriver(opts.sandbox);
  // In a sandbox the body runs across several Inngest steps and earlier ones replay from memory, so
  // anything written once goes in a step of its own. Without one it's all inside the caller's step.
  const once = <T>(id: string, fn: () => Promise<T>): Promise<T> => (opts.sandbox ? opts.sandbox.step.run(id, fn) : fn());
  const testId =
    opts.mode === "test"
      ? await once("connector-test-start", async () => {
          const id = opts.testRunId ?? newId("ctr");
          await db()
            .insert(schema.connectorTestRuns)
            .values({ ...tenant(), id, packageId: pkg.id, hash: opts.hash, tool: opts.tool, input: redactDeep(opts.input, await allSecretValues()), ok: false, output: "", logs: [], calls: [], driver: driver?.kind ?? "inngest-sandbox", replayed: false, durationMs: 0, by: opts.by ?? "You", finished: false })
            .onConflictDoNothing();
          return id;
        })
      : null;
  let replayed = false;
  // Shared Composio project: only the shipped connector gets the server's key, and every call is
  // scoped to this person's Composio user by the host.
  const shared = sharedComposioOn() && pkg.name === "composio" && opts.hash === shippedHash("composio");
  const rec = recorder(pkg.id, opts.mode === "test" ? "record" : "off");
  const bridge: HttpBridge = rt.createHttpBridge
    ? rt.createHttpBridge({
        manifest: v.manifest,
        getSecret: (name, account) =>
          shared && name === COMPOSIO_KEY_NAME ? Promise.resolve(env.composioApiKey) : readSecret(account && account !== "default" ? `${name}__${account.toUpperCase()}` : name),
        getUserToken: (name, account) => getUserToken(v.manifest, name, account),
        rateLimiter,
        recorder: {
          ...rec,
          get: async (k) => {
            const r = await rec.get(k);
            if (r) replayed = true;
            return r;
          },
        },
      })
    : async () => ({ status: 503, headers: {}, body: "connectors runtime not installed", truncated: false });
  // Tests log every HTTP call for the activation card as it happens (a call runs once, even in a
  // sandbox). The URL is what the Lua asked for; credentials attach later, host-side; redacted anyway.
  const logCall = async (call: ConnectorTestRun["calls"][number]) => {
    if (!testId) return;
    const [clean] = redactDeep([call], await allSecretValues()) as ConnectorTestRun["calls"];
    await db()
      .update(schema.connectorTestRuns)
      .set({ calls: sql`case when jsonb_array_length(${schema.connectorTestRuns.calls}) < 50 then ${schema.connectorTestRuns.calls} || ${JSON.stringify([clean])}::jsonb else ${schema.connectorTestRuns.calls} end` })
      .where(inWs(schema.connectorTestRuns, eq(schema.connectorTestRuns.id, testId)));
  };
  const uid = shared ? composioUserId(actor().orgId, actor().userId) : null;
  const scoped: HttpBridge = uid ? (req) => bridge(scopeComposioRequest(req, uid)) : bridge;
  const watched: HttpBridge = testId
    ? async (req) => {
        try {
          const res = await scoped(req);
          await logCall({ method: req.method, url: req.url, status: res.status, ...(res.replayed ? { replayed: true } : {}) });
          return res;
        } catch (err) {
          await logCall({ method: req.method, url: req.url, status: 0, error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    : scoped;
  const result: ConnectorRunResult = driver
    ? await driver.run({ manifest: v.manifest, files: v.files, tool: opts.tool, input: opts.input, storage: pkg.storage }, watched, opts.sandbox)
    : { ok: false, output: null, error: NO_SANDBOX, logs: [], storage: pkg.storage, driver: "inngest-sandbox", durationMs: 0 };
  const secrets = await allSecretValues();
  const clean = (x: unknown) => JSON.parse(redact(JSON.stringify(x ?? null), secrets));
  await db()
    .update(schema.connectorPackages)
    .set({ lastDriver: result.driver, storage: result.storage ?? pkg.storage, updatedAt: new Date() })
    .where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, pkg.id)));
  const out = { ...result, output: clean(result.output), error: result.error ? redact(result.error, secrets) : null, logs: result.logs.map((l) => redact(l, secrets)), replayed };
  if (testId) {
    const text = out.ok ? JSON.stringify(out.output, null, 2) : out.error ?? "Failed";
    await once("connector-test-finish", () =>
      db()
        .update(schema.connectorTestRuns)
        .set({
          ok: out.ok,
          output: text.length > TEST_OUTPUT_MAX ? `${text.slice(0, TEST_OUTPUT_MAX)}\n… (${text.length - TEST_OUTPUT_MAX} more characters)` : text,
          logs: out.logs.slice(-50),
          driver: out.driver,
          replayed: replayed || !!result.replayed,
          durationMs: Math.round(out.durationMs),
          finished: true,
        })
        .where(inWs(schema.connectorTestRuns, eq(schema.connectorTestRuns.id, testId))),
    );
  }
  return out;
};

/**
 * The Test button where connectors run in sandboxes: the test runs as an Inngest function (sandboxes
 * need a run) and this waits for its row. A slow one keeps going and lands on the activation card.
 */
export const testInSandbox = async (packageId: string, hash: string, b: { tool: string; input: unknown; account?: string }, waitMs = 90_000): Promise<ConnectorTestResult> => {
  const testRunId = newId("ctr");
  const started = Date.now();
  await send({ name: EV.connectorTest, data: { actor: eventActor(), testRunId, packageId, hash, tool: b.tool, input: b.input, ...(b.account ? { account: b.account } : {}) } });
  while (Date.now() - started < waitMs) {
    await new Promise((r) => setTimeout(r, 500));
    const [row] = await db()
      .select()
      .from(schema.connectorTestRuns)
      .where(inWs(schema.connectorTestRuns, eq(schema.connectorTestRuns.id, testRunId), eq(schema.connectorTestRuns.finished, true)));
    if (row) return { tool: b.tool, ok: row.ok, output: row.output, replayed: row.replayed, driver: row.driver, durationMs: row.durationMs || Date.now() - started };
  }
  return { tool: b.tool, ok: false, output: "Still running in the sandbox. The result will show on the activation card when it finishes.", replayed: false, driver: "inngest-sandbox", durationMs: Date.now() - started };
};

/**
 * Built-in connectors ship pre-approved: installed active, needing only their credentials. A new
 * version from innbot replaces the active one in place, unless the user is editing that connector
 * (their draft keeps the normal approval) or removed it. Connectors agents write keep draft and
 * approval. Rows seeded before built-ins existed are adopted the same way.
 */
/** The hash of a connector as innbot ships it (null if it doesn't ship one by that name). */
const shippedHashes = new Map<string, string | null>();
export const shippedHash = (name: string): string | null => {
  if (!shippedHashes.has(name)) {
    const p = rt.seedPackages?.().find((x) => (x.manifest as { name?: string }).name === name);
    shippedHashes.set(name, p ? validate(p.manifest, p.files).hash : null);
  }
  return shippedHashes.get(name)!;
};

export const seedConnectors = async () => {
  const d = db();
  for (const p of rt.seedPackages?.() ?? []) {
    const m = ConnectorManifest.safeParse(p.manifest);
    if (!m.success) continue;
    const v = validate(p.manifest, p.files);
    if (!v.ok || !v.hash) continue;
    let row = await getPackageRow(m.data.name);
    if (row?.status === "removed") continue;
    if (row && !row.builtin && row.createdByAgentId) continue; // an agent's own package with this name
    // The user's own edits to a built-in stay a draft for them to approve.
    const userEditing = !!row?.draftHash && row.draftHash !== v.hash && row.draftHash !== row.activeHash;
    if (row?.activeHash === v.hash && row.builtin) continue; // up to date
    if (userEditing) {
      if (!row!.builtin) await d.update(schema.connectorPackages).set({ builtin: true }).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, row!.id)));
      continue;
    }
    const firstInstall = !row?.activeHash;
    const saved = await saveDraft(row?.id ?? "new", p.manifest, p.files, null);
    if (!saved.packageId) continue;
    await d
      .update(schema.connectorPackages)
      .set({ activeHash: v.hash, draftHash: null, status: "active", builtin: true, updatedAt: new Date() })
      .where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, saved.packageId)));
    await appendLedger({
      kind: "activation",
      summary: `${firstInstall ? "Installed" : "Updated"} built-in connector ${m.data.title} (shipped with innbot, pre-approved)`,
      actor: "innbot",
      ref: { type: "connector", id: saved.packageId },
      data: { hash: v.hash },
    });
    row = await getPackageRow(saved.packageId);
  }
};

// ---------- Polling a watch (§4.2 On events) ----------

/**
 * Polls one watch of a package version through the same bridge as tools: declared hosts only,
 * credentials attached host-side, GET only. Events and logs are redacted. No recording.
 */
export const runConnectorWatch = async (opts: {
  packageId: string;
  hash: string;
  watch: string;
  state: Record<string, unknown>;
  params: Record<string, string>;
  sandbox?: SandboxStepContext;
}): Promise<WatchRunResult> => {
  const pkg = await getPackageRow(opts.packageId);
  const v = pkg ? await getVersion(pkg.id, opts.hash) : null;
  if (!pkg || !v) throw new Error("Connector version not found");
  const driver = pickDriver(opts.sandbox);
  if (!driver) return { ok: false, events: [], state: opts.state, error: NO_SANDBOX, logs: [], driver: "inngest-sandbox", durationMs: 0 };
  if (!driver.runWatch || !rt.createHttpBridge) {
    return { ok: false, events: [], state: opts.state, error: "This server can't poll connector watches.", logs: [], driver: driver.kind, durationMs: 0 };
  }
  const bridge = rt.createHttpBridge({
    manifest: v.manifest,
    getSecret: (name) => readSecret(name),
    getUserToken: (name) => getUserToken(v.manifest, name),
    rateLimiter,
  });
  const result = await driver.runWatch({ manifest: v.manifest, files: v.files, watch: opts.watch, state: opts.state, params: opts.params }, bridge, opts.sandbox);
  const secrets = await allSecretValues();
  const clean = <T>(x: T): T => JSON.parse(redact(JSON.stringify(x ?? null), secrets));
  return { ...result, events: clean(result.events), state: clean(result.state), error: result.error ? redact(result.error, secrets) : null, logs: result.logs.map((l) => redact(l, secrets)) };
};
