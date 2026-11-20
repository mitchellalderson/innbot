// MCP servers (§3.5, §13): remote servers added, tested, switched on and off and removed without a
// restart. Each run builds `tool.mcp()` from the rows it may use, so a change applies at the next run.
//
// - Credentials are never in the row: a bearer or header value is the caller's own named secret, read
//   inside the call with `secret()`; OAuth is the SDK's per-user sign-in, its tokens kept (encrypted)
//   in mcp_oauth_store.
// - Test before saving: add and edit list the server's tools first and refuse to save on failure.
// - Plain keys are refused: a key-like value in the URL is an error that offers a secret instead.
import { and, eq, sql } from "drizzle-orm";
import { secret, tool, type McpOAuthStore, type McpServer as SdkMcpServer } from "inngest/experimental";
import {
  keysInUrl,
  mcpEffect,
  type McpAuth,
  type McpServer,
  type McpTestResult,
  type McpToolInfo,
} from "@innbot/shared";
import { db, schema } from "../db/client";
import { editable, inWs, mine, tenant } from "../db/scope";
import { env } from "../env";
import { decrypt, encrypt, sha256 } from "../lib/crypto";
import { HttpError } from "../api/http";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { actor, asSystem, me, withActor, type Actor } from "../lib/tenant";
import { readSecret } from "./secrets";
import { mcpServerIds } from "./toolReach";

const t = schema.mcpServers;
export type McpRow = typeof t.$inferSelect;

// ---------- OAuth store (McpOAuthStore over Postgres) ----------

const storeScope = (key: string) => ({ orgId: "mcp", scope: "org" as const, ownerUserId: "mcp-oauth", name: key });
const s = schema.mcpOAuthStore;

/**
 * The SDK's per-user OAuth store. compareAndSet is atomic: an UPDATE guarded by the hash of the value
 * expected, or an INSERT that does nothing if the key exists. Values are raw tokens, so encrypted.
 */
export const oauthStore: McpOAuthStore = {
  get: (key) =>
    asSystem(async () => {
      const [row] = await db().select().from(s).where(eq(s.key, key));
      if (!row) return null;
      try {
        return decrypt(row.value, storeScope(key));
      } catch {
        return null;
      }
    }),
  compareAndSet: (key, expected, next) =>
    asSystem(async () => {
      const value = encrypt(next, storeScope(key));
      const valueHash = sha256(next);
      if (expected === null) {
        const rows = await db().insert(s).values({ key, value, valueHash }).onConflictDoNothing().returning({ key: s.key });
        return rows.length === 1;
      }
      const rows = await db()
        .update(s)
        .set({ value, valueHash, updatedAt: new Date() })
        .where(and(eq(s.key, key), eq(s.valueHash, sha256(expected))))
        .returning({ key: s.key });
      return rows.length === 1;
    }),
  delete: (key) =>
    asSystem(async () => {
      await db().delete(s).where(eq(s.key, key));
    }),
};

export const MCP_CALLBACK_PATH = "/api/mcp/callback";
export const redirectUri = () => `${env.publicUrl.replace(/\/$/, "")}${MCP_CALLBACK_PATH}`;

/** The OAuth user key: one person in one workspace. */
const oauthUser = (a: Actor) => `${a.orgId}:${a.userId}`;

// ---------- Building tool.mcp() from a row ----------

export interface BuildOpts {
  /** Who the calls act for: their secrets, their OAuth sign-in. */
  actor: Actor;
  /** Where to tell the person to sign in (runs post a card; the app opens the link itself). */
  onNeedsAuthorization?: (call: { url: string; server: string }) => Promise<void>;
  fetch?: typeof fetch;
}

const secretFrom = (name: string, a: Actor) =>
  secret(async () => {
    const v = await withActor(a, () => readSecret(name));
    if (v === null) throw new HttpError(422, "missing_secret", `The secret ${name} isn't set. Add it in Settings › Secrets.`);
    return v;
  });

/** `tool.mcp()` for a server row (or a draft), acting for `opts.actor`. The id keys stored sign-ins. */
export const sdkServer = (row: { id: string; url: string; auth: McpAuth }, opts: BuildOpts): SdkMcpServer => {
  const a = row.auth;
  return tool.mcp({
    id: row.id,
    url: row.url,
    timeout: "25s",
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(a.type === "bearer"
      ? { auth: { bearer: secretFrom(a.secret, opts.actor) } }
      : a.type === "header"
        ? { auth: { headers: { [a.header]: secretFrom(a.secret, opts.actor) } } }
        : a.type === "oauth"
          ? {
              auth: {
                oauth: {
                  user: () => oauthUser(opts.actor),
                  redirectUri: redirectUri(),
                  store: oauthStore,
                  clientName: "innbot",
                  ...(a.scopes?.length ? { scopes: a.scopes } : {}),
                  ...(opts.onNeedsAuthorization ? { onNeedsAuthorization: opts.onNeedsAuthorization } : {}),
                },
              },
            }
          : {}),
  });
};

/** The listing the SDK reads (server tools, trimmed, with annotations). Same as tool.mcp's list step. */
export interface Listing {
  tools: { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean } }[];
  connect?: boolean;
}
type Internal = Omit<SdkMcpServer, "~list" | "~build"> & {
  "~list"(name?: string): Promise<Listing>;
  "~build"(name: string, listing: Listing): Record<string, { description?: string; input: unknown; run: (input: unknown, ctx: unknown) => Promise<unknown> }>;
};
/** tool.mcp's own list and build (what its `tools()` and the loop's expansion use), with annotations kept. */
export const internals = (srv: SdkMcpServer) => srv as unknown as Internal;

export const toolInfos = (listing: Listing): McpToolInfo[] =>
  listing.tools.map((x) => ({ name: x.name, description: (x.description ?? "").slice(0, 300), effect: mcpEffect(x.annotations) }));

// ---------- Test ----------

/** Names servers reported, by URL: the SDK reuses its session, so a later test may skip initialize. */
const knownNames = new Map<string, string>();

/** Wraps fetch to read the server's own name from its initialize answer (the SDK doesn't keep it). */
const sniffName = (base: typeof fetch = fetch) => {
  const found: { name: string | null } = { name: null };
  const f: typeof fetch = async (input, init) => {
    const res = await base(input, init);
    const body = typeof init?.body === "string" ? init.body : "";
    if (!found.name && body.includes('"initialize"')) {
      const text = await Promise.race([res.clone().text(), new Promise<string>((r) => setTimeout(() => r(""), 3000))]).catch(() => "");
      const m = /"serverInfo"\s*:\s*\{[^}]*?"name"\s*:\s*"([^"]{1,80})"/.exec(text);
      if (m) found.name = m[1]!;
    }
    return res;
  };
  return { fetch: f, found };
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * Lists a server's tools as `actor`, without saving anything. Returns the plain one-line result the
 * app shows ("Connected — Notion, 12 tools").
 */
export const testServer = async (row: { id: string; url: string; auth: McpAuth; name?: string }, opts: { actor?: Actor; fetch?: typeof fetch } = {}): Promise<McpTestResult> => {
  const at = new Date().toISOString();
  const fail = (message: string): McpTestResult => ({ ok: false, message, serverName: null, tools: [], needsSignIn: false, at });
  const keys = keysInUrl(row.url);
  if (keys.length) return fail(`The URL carries a key (${keys.join(", ")}). Remove it and save the key as a secret.`);
  const sniff = sniffName(opts.fetch);
  let srv: SdkMcpServer;
  try {
    srv = sdkServer(row, { actor: opts.actor ?? actor(), fetch: sniff.fetch });
  } catch (err) {
    return fail(plainError(err));
  }
  try {
    const listing = await internals(srv)["~list"](row.name ?? "server");
    if (listing.connect) {
      return { ok: true, message: "Sign in to finish connecting.", serverName: null, tools: [], needsSignIn: true, at };
    }
    const tools = toolInfos(listing);
    if (sniff.found.name) knownNames.set(row.url, sniff.found.name);
    const serverName = sniff.found.name ?? knownNames.get(row.url) ?? null;
    const label = serverName ?? row.name ?? new URL(row.url).hostname;
    return { ok: true, message: `Connected — ${label}, ${plural(tools.length, "tool")}`, serverName, tools, needsSignIn: false, at };
  } catch (err) {
    return fail(plainError(err));
  }
};

const plainError = (err: unknown) => {
  const m = String((err as Error)?.message ?? err);
  if (err instanceof HttpError) return m;
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(m)) return "Couldn't reach the server. Check the URL.";
  if (/\b401\b|unauthori[sz]ed/i.test(m)) return "The server refused the credentials.";
  if (/\b404\b/.test(m)) return "Nothing answered at that URL. MCP servers often end in /mcp.";
  return `Couldn't connect: ${m.slice(0, 200)}`;
};

// ---------- Rows ----------

const toApi = async (row: McpRow, agentIds: string[] = []): Promise<McpServer> => ({
  id: row.id,
  name: row.name,
  url: row.url,
  transport: row.transport,
  auth: row.auth,
  enabled: row.enabled,
  lastTest: row.lastTest ?? null,
  // The SDK keeps a person's token under `token:<server id>:<user>` (mcpOAuth.ts tokenKey).
  signedIn: row.auth.type === "oauth" ? (await oauthStore.get(`token:${row.id}:${encodeURIComponent(oauthUser(actor()))}`)) !== null : null,
  agentIds,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Which of my agents have each server in their current tool scope. */
const grantsByServer = async () => {
  const agents = await db().select().from(schema.agents).where(editable(schema.agents, eq(schema.agents.deleted, false)));
  const versions = await db().select().from(schema.agentConfigVersions).where(inWs(schema.agentConfigVersions));
  const out = new Map<string, { id: string; name: string }[]>();
  for (const a of agents) {
    const cfg = versions.find((v) => v.agentId === a.id && v.version === a.configVersion)?.config;
    for (const sid of cfg ? await mcpServerIds(cfg.toolScope) : []) out.set(sid, [...(out.get(sid) ?? []), { id: a.id, name: a.name }]);
  }
  return out;
};

export const listServers = async (): Promise<McpServer[]> => {
  const rows = await db().select().from(t).where(inWs(t)).orderBy(t.name);
  const grants = await grantsByServer();
  return Promise.all(rows.map((r) => toApi(r, (grants.get(r.id) ?? []).map((a) => a.id))));
};

export const getServerRow = async (id: string) => (await db().select().from(t).where(inWs(t, eq(t.id, id))))[0] ?? null;
export const getServerByName = async (name: string) => (await db().select().from(t).where(inWs(t, eq(t.name, name))))[0] ?? null;

export const serverApi = async (row: McpRow) => toApi(row, ((await grantsByServer()).get(row.id) ?? []).map((a) => a.id));

/** Refuses plain keys in a URL with an offer to use a secret (§13). */
export const assertNoPlainKeys = (url: string) => {
  const keys = keysInUrl(url);
  if (keys.length) {
    throw new HttpError(422, "plain_key", `That URL carries a key (${keys.join(", ")}). Keys are never stored in plain config: save it as a secret and send it in a header instead.`);
  }
};

export interface AddInput {
  name: string;
  url: string;
  auth: McpAuth;
  enabled?: boolean;
}

/** Tests, then saves. Nothing is saved if the test fails (an OAuth server may save before sign-in). */
export const addServer = async (input: AddInput, by: string = "user", opts: { fetch?: typeof fetch } = {}): Promise<McpServer> => {
  assertNoPlainKeys(input.url);
  if (await getServerByName(input.name)) throw new HttpError(409, "conflict", `There's already a server named ${input.name}.`);
  const id = newId("mcp");
  const test = await testServer({ id, ...input }, opts);
  if (!test.ok) throw new HttpError(422, "test_failed", test.message);
  const [row] = await db()
    .insert(t)
    .values({ ...tenant(), id, name: input.name, url: input.url, auth: input.auth, enabled: input.enabled ?? true, lastTest: test, createdByUserId: me() })
    .returning();
  await appendLedger({ kind: "connection", summary: `MCP server ${input.name} added (${test.message})`, actor: by, ref: { type: "mcp_server", id } });
  return serverApi(row!);
};

export const updateServer = async (id: string, patch: Partial<AddInput>, by = "user", opts: { fetch?: typeof fetch } = {}): Promise<McpServer> => {
  const row = await getServerRow(id);
  if (!row) throw new HttpError(404, "not_found", "MCP server not found.");
  const next = { name: patch.name ?? row.name, url: patch.url ?? row.url, auth: patch.auth ?? row.auth };
  if (patch.url) assertNoPlainKeys(patch.url);
  if (patch.name && patch.name !== row.name && (await getServerByName(patch.name))) throw new HttpError(409, "conflict", `There's already a server named ${patch.name}.`);
  let lastTest = row.lastTest;
  // Where it points or how it signs in changed: test again before saving.
  if (patch.url !== undefined || patch.auth !== undefined) {
    lastTest = await testServer({ id, ...next }, opts);
    if (!lastTest.ok) throw new HttpError(422, "test_failed", lastTest.message);
  }
  const [updated] = await db()
    .update(t)
    .set({ ...next, ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}), lastTest, updatedAt: new Date() })
    .where(inWs(t, eq(t.id, id)))
    .returning();
  if (patch.enabled !== undefined && patch.enabled !== row.enabled) {
    await appendLedger({ kind: "connection", summary: `MCP server ${row.name} switched ${patch.enabled ? "on" : "off"}`, actor: by, ref: { type: "mcp_server", id } });
  }
  return serverApi(updated!);
};

export const retestServer = async (id: string, opts: { fetch?: typeof fetch } = {}) => {
  const row = await getServerRow(id);
  if (!row) throw new HttpError(404, "not_found", "MCP server not found.");
  const lastTest = await testServer(row, opts);
  const [updated] = await db().update(t).set({ lastTest, updatedAt: new Date() }).where(inWs(t, eq(t.id, id))).returning();
  return serverApi(updated!);
};

export const deleteImpact = async (id: string) => ({ agents: (await grantsByServer()).get(id) ?? [] });

export const removeServer = async (id: string, by = "user") => {
  const row = await getServerRow(id);
  if (!row) return false;
  await db().delete(t).where(inWs(t, eq(t.id, id)));
  await appendLedger({ kind: "connection", summary: `MCP server ${row.name} removed`, actor: by, ref: { type: "mcp_server", id } });
  return true;
};

/** Starts the current user's OAuth sign-in from the app; returns the link to open. */
export const startSignIn = async (id: string) => {
  const row = await getServerRow(id);
  if (!row) throw new HttpError(404, "not_found", "MCP server not found.");
  if (row.auth.type !== "oauth") throw new HttpError(400, "bad_request", "This server doesn't use sign-in.");
  const srv = sdkServer(row, { actor: actor() }) as unknown as { oauth: { start(user: string, server: string, signal?: AbortSignal): Promise<{ url: string }> } };
  const started = await srv.oauth.start(oauthUser(actor()), row.name, AbortSignal.timeout(15_000));
  return { url: started.url };
};

export const signOut = async (id: string) => {
  const row = await getServerRow(id);
  if (!row) throw new HttpError(404, "not_found", "MCP server not found.");
  if (row.auth.type === "oauth") await sdkServer(row, { actor: actor() }).disconnect(oauthUser(actor()));
  return serverApi(row);
};

/** Servers an agent's runs may use: in its scope, enabled, and still present. */
export const serversForScope = async (ids: string[]) => {
  if (!ids.length) return [];
  const rows = await db().select().from(t).where(inWs(t, eq(t.enabled, true)));
  return rows.filter((r) => ids.includes(r.id));
};

/** Count, for the Settings badge. */
export const countServers = async () => Number((await db().select({ n: sql<number>`count(*)` }).from(t).where(inWs(t)))[0]?.n ?? 0);
