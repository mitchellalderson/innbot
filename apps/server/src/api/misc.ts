import { Hono } from "hono";
import { maybeWelcome } from "../services/onboarding";
import { desc, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
import { listConsolidations, undoConsolidation } from "../services/memoryTidy";
import { ConnectorDraftBody, ConnectorTestBody, ModelProvider, Settings, type TaskItem } from "@innbot/shared";
import { z } from "zod";
import { db, schema } from "../db/client";
import { editable, inWs, isAdmin, mine, ours, tenant } from "../db/scope";
import { slugify } from "../lib/ids";
import { actor, me } from "../lib/tenant";
import { appendLedger, readLedger } from "../lib/ledger";
import { localDay } from "../lib/schedule";
import { env, SERVER_VERSION } from "../env";
import { envKeys, modelReady } from "../inngest/models";
import { workspaceInfo } from "../services/accounts";
import { agentSummaries, defaultAgentRow } from "../services/agents";
import { ACTIVE_RUN, listChannels } from "../services/channels";
import { finishSignIn, signInStatus, signOut, SignInError, startSignIn } from "../services/connectorOAuth";
import { activate, activationPlan, driverKind, getPackageRow, runConnectorTool, saveDraft, testInSandbox, toConnector } from "../services/connectors";
import { toMemory } from "../services/map";
import { setSecret } from "../services/secrets";
import { sharedComposioOn } from "../services/sharedComposio";
import { getSettings, updateSettings } from "../services/settings";
import { bad, body, HttpError, notFound } from "./http";
import { getWorkspaceContext, setWorkspaceContext, WORKSPACE_CONTEXT_MAX, WorkspaceContextError } from "../services/workspaceContext";

export const bootstrapApi = new Hono().get("/bootstrap", async (c) => {
  const [agents, channels, settings, home] = await Promise.all([agentSummaries(), listChannels(), getSettings(), defaultAgentRow()]);
  const [spend] = await db()
    .select()
    .from(schema.spend)
    .where(mine(schema.spend, eq(schema.spend.day, localDay(new Date(), settings.timezone)), eq(schema.spend.key, "total")));
  const a = actor();
  const wsInfo = await workspaceInfo(a.orgId);
  return c.json({
    account: { authMode: env.authMode, userId: a.userId, workspaceId: a.orgId, workspaceName: wsInfo.name, personal: wsInfo.personal, role: a.role },
    serverVersion: SERVER_VERSION,
    settings,
    agents,
    channels,
    homeChannelId: home?.dmChannelId ?? "",
    waitingTotal: agents.reduce((n, a) => n + a.waitingCount, 0),
    fleet: { needsYou: agents.filter((a) => a.status === "needs_you").length, working: agents.filter((a) => a.status === "working").length },
    spendToday: { usd: spend?.usd ?? 0, capUsd: settings.dailySpendCapUsd },
    modelReady: await modelReady(),
    connectorDriver: driverKind(),
    // Hidden if absent (§6.10): stubbed features (bundles, gateways, devices, code mode, audit) are left out.
    features: ["routines", "connectors", "memory", "docs", "ledger", "webhooks", "waits", "outbox", "mcp", "skills", ...(sharedComposioOn() ? ["shared-composio"] : [])],
  });
});

export const connectorsApi = new Hono()
  // The provider's redirect after a connector sign-in. Public (no session): the state names the user.
  .get("/connectors/oauth/callback", async (c) => {
    const r = await finishSignIn({ state: c.req.query("state"), code: c.req.query("code"), error: c.req.query("error") });
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.html(r.html, r.ok ? 200 : 400);
  })
  .get("/connectors/:id/oauth", async (c) => c.json(await signInStatus(c.req.param("id"))))
  .post("/connectors/:id/oauth/start", async (c) => {
    const b = await body(c, z.object({ credential: z.string().optional() }));
    try {
      const s = await startSignIn({ packageId: c.req.param("id"), credential: b.credential });
      return c.json({ url: s.url, expiresAt: s.expiresAt });
    } catch (err) {
      if (err instanceof SignInError) throw bad(err.message);
      throw err;
    }
  })
  .delete("/connectors/:id/oauth/:credential", async (c) => c.json({ ok: await signOut(c.req.param("credential")) }))
  .get("/connectors", async (c) => {
    const rows = await db().select().from(schema.connectorPackages).where(inWs(schema.connectorPackages)).orderBy(schema.connectorPackages.name);
    return c.json(await Promise.all(rows.filter((r) => r.status !== "removed").map(toConnector)));
  })
  .get("/connectors/:id", async (c) => {
    const row = await getPackageRow(c.req.param("id"));
    if (!row) throw notFound("Connector");
    return c.json(await toConnector(row));
  })
  .post("/connectors/:id/draft", async (c) => {
    const b = await body(c, ConnectorDraftBody);
    const { validation } = await saveDraft(c.req.param("id"), b.manifest, b.files, null);
    return c.json({ ok: validation.ok, errors: validation.errors, hash: validation.hash });
  })
  .post("/connectors/:id/test", async (c) => {
    const b = await body(c, ConnectorTestBody);
    const row = await getPackageRow(c.req.param("id"));
    const hash = row?.draftHash ?? row?.activeHash;
    if (!row || !hash) throw notFound("Connector");
    const started = Date.now();
    // Sandboxes need an Inngest run, so with that driver (always on Cloud) the test runs as one and
    // this waits for its result. Otherwise (Dev Server) it runs here in WASM.
    if (driverKind() === "inngest-sandbox") return c.json(await testInSandbox(row.id, hash, b));
    const res = await runConnectorTool({ packageId: row.id, hash, tool: b.tool, input: b.input, account: b.account, mode: "test" });
    return c.json({
      tool: b.tool,
      ok: res.ok,
      output: res.ok ? JSON.stringify(res.output, null, 2) : res.error ?? "Failed",
      replayed: res.replayed,
      driver: res.driver,
      durationMs: res.durationMs || Date.now() - started,
    });
  })
  .get("/connectors/:id/activation", async (c) => {
    const plan = await activationPlan(c.req.param("id"));
    if (!plan) throw notFound("Connector draft");
    return c.json(plan);
  })
  .post("/connectors/:id/activate", async (c) => {
    const b = await body(c, z.object({ hash: z.string() }));
    try {
      await activate(c.req.param("id"), b.hash);
    } catch (err) {
      throw bad((err as Error).message);
    }
    return c.json(await toConnector((await getPackageRow(c.req.param("id")))!));
  })
  .delete("/connectors/:id", async (c) => {
    const row = await getPackageRow(c.req.param("id"));
    if (!row) throw notFound("Connector");
    await db().update(schema.connectorPackages).set({ status: "removed", activeHash: null, updatedAt: new Date() }).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, row.id)));
    await appendLedger({ kind: "activation", summary: `Removed connector ${row.name}`, actor: "user", ref: { type: "connector", id: row.id } });
    return c.json({ ok: true });
  });

export const memoryApi = new Hono()
  // Yours, plus the team's (learned in team channels).
  .get("/memory", async (c) => c.json((await db().select().from(schema.memories).where(ours(schema.memories, isNull(schema.memories.deletedAt))).orderBy(desc(schema.memories.updatedAt))).map(toMemory)))
  .get("/memory/consolidations", async (c) => c.json(await listConsolidations()))
  .post("/memory/consolidations/:id/undo", async (c) => {
    const out = await undoConsolidation(c.req.param("id"));
    if (!out) throw notFound("Tidy-up");
    return c.json(out);
  })
  .post("/memory/:id/pin", async (c) => {
    const b = await body(c, z.object({ pinned: z.boolean() }));
    // Keeping a note also clears any flag on it: the user has looked at it.
    const [row] = await db()
      .update(schema.memories)
      .set(b.pinned ? { pinned: true, flag: null, flagNote: null } : { pinned: false })
      .where(editable(schema.memories, eq(schema.memories.id, c.req.param("id")), isNull(schema.memories.deletedAt)))
      .returning();
    if (!row) throw notFound("Memory");
    await appendLedger({ kind: "memory_write", summary: b.pinned ? "Kept a memory" : "Stopped keeping a memory", actor: "user", ref: { type: "memory", id: row.id } });
    return c.json(toMemory(row));
  })
  .patch("/memory/:id", async (c) => {
    const b = await body(c, z.object({ text: z.string() }));
    // The user's edit is verified by definition.
    const [row] = await db().update(schema.memories).set({ text: b.text, unverified: false, flag: null, flagNote: null, updatedAt: new Date() }).where(editable(schema.memories, eq(schema.memories.id, c.req.param("id")))).returning();
    if (!row) throw notFound("Memory");
    await appendLedger({ kind: "memory_write", summary: "Edited a memory", actor: "user", ref: { type: "memory", id: row.id } });
    return c.json(toMemory(row));
  })
  .delete("/memory/:id", async (c) => {
    const rows = await db().delete(schema.memories).where(editable(schema.memories, eq(schema.memories.id, c.req.param("id")))).returning();
    if (rows.length) await appendLedger({ kind: "memory_write", summary: "Deleted a memory", actor: "user", ref: { type: "memory", id: c.req.param("id") } });
    return c.json({ ok: rows.length > 0 });
  });

export const buildTasks = async (): Promise<TaskItem[]> => {
  const d = db();
  const out: TaskItem[] = [];
  const dayAgo = new Date(Date.now() - 24 * 3600_000);
  // Waits and channel suggestions have no initiator column: they're this user's when their agent is.
  const myAgents = (await d.select({ id: schema.agents.id }).from(schema.agents).where(ours(schema.agents))).map((a) => a.id);
  for (const a of await d.select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.initiatorUserId, me()), eq(schema.approvals.status, "pending"))))
    out.push({ id: `apr:${a.id}`, group: "needs_you", title: `${a.askingLabel} wants to run ${a.tool}`, agentId: a.askingAgentId, channelId: a.channelId, ref: { type: "approval", id: a.id }, at: a.createdAt.toISOString() });
  for (const s of await d.select().from(schema.secretRequests).where(inWs(schema.secretRequests, eq(schema.secretRequests.initiatorUserId, me()), eq(schema.secretRequests.status, "pending"))))
    out.push({ id: `sec:${s.id}`, group: "needs_you", title: `Secret requested: ${s.name}`, agentId: s.agentId, channelId: s.channelId, ref: { type: "secret_request", id: s.id }, at: s.createdAt.toISOString() });
  for (const s of await d.select().from(schema.channelSuggestions).where(inWs(schema.channelSuggestions, eq(schema.channelSuggestions.status, "pending"), inArray(schema.channelSuggestions.agentId, myAgents))))
    out.push({ id: `sug:${s.id}`, group: "needs_you", title: `Channel suggested: #${s.slug}`, agentId: s.agentId, channelId: s.fromChannelId, ref: { type: "channel_suggestion", id: s.id }, at: s.createdAt.toISOString() });
  for (const r of await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.initiatorUserId, me()), inArray(schema.runs.status, ACTIVE_RUN))))
    out.push({ id: `run:${r.id}`, group: r.status === "queued" ? "queued" : "running", title: r.phaseDetail ?? (r.status === "queued" ? "Queued" : "Working"), agentId: r.agentId, channelId: r.channelId, ref: { type: "run", id: r.id }, at: r.startedAt.toISOString() });
  for (const o of await d.select().from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.initiatorUserId, me()), eq(schema.outbox.status, "queued"))))
    out.push({ id: `obx:${o.id}`, group: "held", title: `Waiting in outbox: ${o.summary}`, agentId: o.agentId, channelId: o.channelId, ref: { type: "outbox", id: o.id }, at: o.createdAt.toISOString() });
  for (const r of await d.select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.deleted, false), eq(schema.routines.paused, false), isNotNull(schema.routines.nextRunAt))))
    out.push({ id: `rtn:${r.id}`, group: "scheduled", title: r.name, agentId: r.agentId, channelId: r.postToChannelId, ref: { type: "routine", id: r.id }, at: r.nextRunAt!.toISOString() });
  for (const w of await d.select().from(schema.waits).where(inWs(schema.waits, eq(schema.waits.status, "waiting"), inArray(schema.waits.agentId, myAgents))))
    out.push({ id: `wait:${w.id}`, group: "waiting", title: `${w.origin === "loop" ? "Follow up" : "Waiting"}: ${w.description}`, agentId: w.agentId, channelId: w.channelId, ref: { type: "wait", id: w.id }, at: w.expiresAt.toISOString() });
  for (const r of await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.initiatorUserId, me()), eq(schema.runs.status, "failed"), gt(schema.runs.endedAt, dayAgo))))
    out.push({ id: `fail:${r.id}`, group: "failed", title: r.error ? `Failed: ${r.error.slice(0, 80)}` : "Failed", agentId: r.agentId, channelId: r.channelId, ref: { type: "run", id: r.id }, at: (r.endedAt ?? r.startedAt).toISOString() });
  return out;
};

const contextOut = async () => {
  const c = await getWorkspaceContext();
  return { text: c?.text ?? "", updatedAt: c?.updatedAt ?? null, canEdit: isAdmin() };
};

export const miscApi = new Hono()
  .get("/tasks", async (c) => c.json(await buildTasks()))
  // What the organisation does: every agent reads it; owners and admins change it.
  .get("/workspace/context", async (c) => c.json(await contextOut()))
  .put("/workspace/context", async (c) => {
    const b = await body(c, z.object({ text: z.string().max(WORKSPACE_CONTEXT_MAX) }));
    try {
      await setWorkspaceContext(b.text);
    } catch (err) {
      if (err instanceof WorkspaceContextError) throw new HttpError(403, "forbidden", err.message);
      throw err;
    }
    return c.json(await contextOut());
  })
  .get("/usage", async (c) => {
    const settings = await getSettings();
    const rows = await db().select().from(schema.spend).where(mine(schema.spend, eq(schema.spend.day, localDay(new Date(), settings.timezone))));
    const total = rows.find((r) => r.key === "total");
    const routines = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.deleted, false)));
    return c.json({
      today: {
        usd: total?.usd ?? 0,
        inputTokens: total?.inputTokens ?? 0,
        outputTokens: total?.outputTokens ?? 0,
        cacheHitRate: total && total.inputTokens > 0 ? total.cacheRead / total.inputTokens : 0,
      },
      byRoutine: routines.map((r) => ({ routineId: r.id, name: r.name, usdToday: rows.find((x) => x.key === `routine:${r.id}`)?.usd ?? 0, capUsd: r.caps.usdPerDay })),
      byAgent: rows.filter((r) => r.key.startsWith("agent:")).map((r) => ({ agentId: r.key.slice(6), usdToday: r.usd })),
    });
  })
  .get("/ledger", async (c) => c.json(await readLedger()))
  .get("/settings", async (c) => c.json(await getSettings()))
  .patch("/settings", async (c) => {
    const b = await body(c, Settings.partial());
    const before = await getSettings();
    const next = await updateSettings(b);
    if (b.globalAutonomy && b.globalAutonomy !== before.globalAutonomy) {
      await appendLedger({ kind: "grant", summary: `Global autonomy set to ${b.globalAutonomy}`, actor: "user" });
    }
    return c.json(next);
  })
  .get("/providers", async (c) => {
    const rows = await db().select().from(schema.providers).where(mine(schema.providers));
    const out: z.infer<typeof ModelProvider>[] = rows.map((r) => ({ id: r.id, kind: r.kind, label: r.label, baseUrl: r.baseUrl, keySet: !!r.secretName, models: r.models }));
    const env = envKeys();
    if (env.anthropicKey && !rows.some((r) => r.kind === "anthropic")) {
      out.unshift({ id: "anthropic", kind: "anthropic", label: "Anthropic (environment)", baseUrl: null, keySet: true, models: ANTHROPIC_MODELS });
    }
    if (env.openrouterKey && !rows.some((r) => r.kind === "openrouter")) {
      const check = await cachedEnvOpenRouter();
      out.unshift({ id: "openrouter", kind: "openrouter", label: "OpenRouter (environment)", baseUrl: null, keySet: true, models: check.models });
    }
    if (env.openaiKey && !rows.some((r) => r.kind === "openai")) {
      out.push({ id: "openai", kind: "openai", label: "OpenAI (environment)", baseUrl: null, keySet: true, models: [] });
    }
    return c.json(out);
  })
  .post("/providers", async (c) => {
    const b = await body(c, z.object({ kind: ModelProvider.shape.kind, label: z.string(), baseUrl: z.string().nullable(), apiKey: z.string() }));
    // Keys are checked before saving.
    const id = b.kind === "openai_compatible" ? slugify(b.label) : b.kind;
    const check = await checkKey(b.kind, b.baseUrl, b.apiKey, id);
    if (!check.ok) return c.json({ ok: false, message: check.message, provider: null });
    const secretName = b.apiKey ? `PROVIDER_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_KEY` : null;
    if (secretName) await setSecret(secretName, b.apiKey);
    await db()
      .insert(schema.providers)
      .values({ ...tenant(), userId: me(), id, kind: b.kind, label: b.label, baseUrl: b.baseUrl, secretName, models: check.models })
      .onConflictDoUpdate({ target: [schema.providers.orgId, schema.providers.userId, schema.providers.id], set: { label: b.label, baseUrl: b.baseUrl, secretName, models: check.models } });
    await appendLedger({ kind: "connection", summary: `Model provider saved: ${b.label}`, actor: "user", ref: { type: "provider", id } });
    // First model connected on a fresh install: the Chief of Staff says hello in Home.
    void maybeWelcome().catch(() => undefined);
    return c.json({ ok: true, message: `Key works — ${check.models.length} models`, provider: { id, kind: b.kind, label: b.label, baseUrl: b.baseUrl, keySet: !!secretName, models: check.models } });
  });

const ANTHROPIC_MODELS = [
  { id: "anthropic:claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: 200_000 },
  { id: "anthropic:claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 200_000 },
  { id: "anthropic:claude-haiku-5-5", label: "Claude Haiku 5.5", contextWindow: 200_000 },
];

// The environment key's model list, checked at most every 10 minutes.
let envOpenRouterCache: { at: number; result: Awaited<ReturnType<typeof checkKey>> } | null = null;
const cachedEnvOpenRouter = async () => {
  if (envOpenRouterCache && Date.now() - envOpenRouterCache.at < 600_000) return envOpenRouterCache.result;
  const result = await checkKey("openrouter", null, envKeys().openrouterKey, "openrouter");
  envOpenRouterCache = { at: Date.now(), result };
  return result;
};

/** Models listed first in the OpenRouter picker, in this order. */
const OPENROUTER_PINNED = [
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-5.5",
  "anthropic/claude-haiku-5.5",
  "openai/gpt-5.6-sol",
  "google/gemini-3.8-flash",
];

const checkKey = async (kind: "anthropic" | "openai" | "openai_compatible" | "openrouter", baseUrl: string | null, apiKey: string, id: string) => {
  try {
    if (kind === "openrouter") {
      const keyRes = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${apiKey}` } });
      if (!keyRes.ok) return { ok: false, message: `OpenRouter didn't accept the key (${keyRes.status}).`, models: [] };
      const res = await fetch("https://openrouter.ai/api/v1/models");
      const body = (await res.json()) as { data?: { id: string; name?: string; context_length?: number; supported_parameters?: string[] }[] };
      // Agents need tool calling; batch variants can't stream turns.
      const usable = (body.data ?? []).filter((m) => (m.supported_parameters ?? []).includes("tools") && !m.id.endsWith(":batch"));
      const rank = (mid: string) => {
        const i = OPENROUTER_PINNED.indexOf(mid);
        return i < 0 ? OPENROUTER_PINNED.length : i;
      };
      usable.sort((a, b) => rank(a.id) - rank(b.id));
      return {
        ok: true,
        message: "",
        models: usable.map((m) => ({ id: `openrouter:${m.id}`, label: m.name ?? m.id, contextWindow: m.context_length ?? null })),
      };
    }
    if (kind === "anthropic") {
      const res = await fetch(`${baseUrl ?? "https://api.anthropic.com"}/v1/models`, { headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } });
      if (!res.ok) return { ok: false, message: `Anthropic didn't accept the key (${res.status}).`, models: [] };
      const body = (await res.json()) as { data?: { id: string; display_name?: string }[] };
      return { ok: true, message: "", models: (body.data ?? []).map((m) => ({ id: `anthropic:${m.id}`, label: m.display_name ?? m.id, contextWindow: null })) };
    }
    const url = `${(baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/models`;
    const res = await fetch(url, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} });
    if (!res.ok) return { ok: false, message: `${kind === "openai" ? "OpenAI" : "The server"} didn't accept the key (${res.status}).`, models: [] };
    const body = (await res.json()) as { data?: { id: string }[] };
    const prefix = id;
    return { ok: true, message: "", models: (body.data ?? []).slice(0, 200).map((m) => ({ id: `${prefix}:${m.id}`, label: m.id, contextWindow: null })) };
  } catch (err) {
    return { ok: false, message: `Couldn't reach the provider: ${(err as Error).message}`, models: [] };
  }
};

