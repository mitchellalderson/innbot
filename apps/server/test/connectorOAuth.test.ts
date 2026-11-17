// User sign-in OAuth for connectors: PKCE start, single-use and expiring state, code exchange, refresh,
// and the bridge attaching (and redacting) the user's token. Fake fetch only: no network.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { ConnectorManifest } from "@innbot/shared";
import { db, initDb, schema } from "../src/db/client";
import { inWs } from "../src/db/scope";
import { activate, runConnectorTool, saveDraft } from "../src/services/connectors";
import { finishSignIn, getUserToken, SignInError, startSignIn, tokenSecretName } from "../src/services/connectorOAuth";
import { readSecret, setSecret } from "../src/services/secrets";
import { asSystem } from "../src/lib/tenant";

const send = vi.hoisted(() => vi.fn(async (_p: unknown) => {}));
vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send }));

const manifest: ConnectorManifest = {
  name: "acme",
  title: "Acme",
  description: "Test connector with user sign-in.",
  hosts: ["api.acmeoauth.com", "auth.acmeoauth.com"],
  credentials: [
    {
      name: "ACME_TOKEN",
      attach: { type: "oauth", grant: "authorization_code", scopes: ["read"], authorizeUrl: "https://auth.acmeoauth.com/authorize", tokenUrl: "https://auth.acmeoauth.com/token", clientIdSecret: "ACME_CLIENT_ID", clientSecretSecret: "ACME_CLIENT_SECRET" },
    },
  ],
  rateLimit: { requests: 10, perSeconds: 1 },
  limits: { timeoutMs: 5000, memoryMb: 64, maxResponseBytes: 100_000 },
  tools: [{ name: "me", description: "Who am I", effect: "read", untrusted: false, idempotent: true, movesMoney: false, input: { type: "object", properties: {} } }],
  watches: [],
};
const files = {
  "tools/me.lua": `return function()\n  local r = innbot.http.request({ method = "GET", url = "https://api.acmeoauth.com/me", credential = "ACME_TOKEN" })\n  return { status = r.status, body = r.body }\nend\n`,
};

const tokenResponse = (body: Record<string, unknown>) => {
  const seen: { url: string; body: URLSearchParams }[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), body: new URLSearchParams(String(init?.body)) });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, seen };
};

let packageId = "";
beforeAll(async () => {
  await initDb({ url: "memory://" });
  const saved = await saveDraft("new", manifest, files, null);
  if (!saved.packageId) throw new Error(JSON.stringify(saved.validation.errors));
  packageId = saved.packageId;
  await activate(packageId, saved.validation.hash!);
});
afterAll(() => vi.unstubAllGlobals());

describe("connector OAuth sign-in", () => {
  it("needs the user's OAuth app first, then starts with PKCE and a state", async () => {
    await expect(startSignIn({ packageId })).rejects.toThrow(SignInError);
    await expect(startSignIn({ packageId })).rejects.toThrow("/api/connectors/oauth/callback");
    await setSecret("ACME_CLIENT_ID", "client-id-1234");
    await setSecret("ACME_CLIENT_SECRET", "client-secret-5678");
    const s = await startSignIn({ packageId });
    const u = new URL(s.url);
    expect(u.host).toBe("auth.acmeoauth.com");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ response_type: "code", client_id: "client-id-1234", state: s.state, code_challenge_method: "S256", scope: "read" });
    const [row] = await db().select().from(schema.connectorOauthStates).where(inWs(schema.connectorOauthStates, eq(schema.connectorOauthStates.id, s.state)));
    expect(u.searchParams.get("code_challenge")).toBe(createHash("sha256").update(row!.codeVerifier).digest("base64url"));
  });

  it("exchanges the code once, stores the tokens, and refuses the state again", async () => {
    const s = await startSignIn({ packageId });
    const { fetchImpl, seen } = tokenResponse({ access_token: "access-token-1111", refresh_token: "refresh-token-1111", expires_in: 3600 });
    const r = await asSystem(() => finishSignIn({ state: s.state, code: "the-code" }, fetchImpl));
    expect(r.ok).toBe(true);
    expect(r.html).not.toContain("access-token");
    expect(Object.fromEntries(seen[0]!.body)).toMatchObject({ grant_type: "authorization_code", code: "the-code", client_id: "client-id-1234", client_secret: "client-secret-5678" });
    expect(seen[0]!.body.get("code_verifier")).toBeTruthy();
    expect(send).toHaveBeenCalledWith({ name: "innbot/connector.oauth.done", data: { state: s.state, status: "signed_in" } });
    expect(await getUserToken(manifest, "ACME_TOKEN", null, fetchImpl)).toBe("access-token-1111");
    expect((await finishSignIn({ state: s.state, code: "again" }, fetchImpl)).ok).toBe(false);
  });

  it("refuses an expired state", async () => {
    const s = await startSignIn({ packageId });
    await db().update(schema.connectorOauthStates).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(inWs(schema.connectorOauthStates, eq(schema.connectorOauthStates.id, s.state)));
    const r = await finishSignIn({ state: s.state, code: "late" }, tokenResponse({}).fetchImpl);
    expect(r).toMatchObject({ ok: false });
    expect(r.html).toContain("expired");
  });

  it("refreshes a token about to expire and keeps the refresh token", async () => {
    await setSecret(tokenSecretName("ACME_TOKEN"), JSON.stringify({ access_token: "access-token-1111", refresh_token: "refresh-token-1111", expires_at: Date.now() + 10_000 }));
    const { fetchImpl, seen } = tokenResponse({ access_token: "access-token-2222", expires_in: 3600 });
    expect(await getUserToken(manifest, "ACME_TOKEN", null, fetchImpl)).toBe("access-token-2222");
    expect(seen[0]!.body.get("grant_type")).toBe("refresh_token");
    expect(JSON.parse((await readSecret(tokenSecretName("ACME_TOKEN")))!)).toMatchObject({ access_token: "access-token-2222", refresh_token: "refresh-token-1111" });
  });

  it("the bridge attaches the user's token and redacts it from what the tool sees", async () => {
    const calls: Record<string, string>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      calls.push(init?.headers as Record<string, string>);
      return new Response(JSON.stringify({ echoed: (init?.headers as Record<string, string>).authorization }), { status: 200 });
    });
    const res = await runConnectorTool({ packageId, hash: (await db().select().from(schema.connectorPackages).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.id, packageId))))[0]!.activeHash!, tool: "me", input: {}, mode: "call" });
    expect(res.ok).toBe(true);
    expect(calls[0]!.authorization).toBe("Bearer access-token-2222");
    expect(JSON.stringify(res.output)).not.toContain("access-token-2222");
  });
});
