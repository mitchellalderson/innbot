// User sign-in OAuth for Lua connectors (authorization_code + PKCE). The user's own OAuth app (client id
// and secret, stored as their secrets) signs them in; the host keeps their tokens encrypted as a secret
// named <CREDENTIAL>__OAUTH, refreshes them, and attaches them in the bridge. Tokens never reach the
// Lua, the model, a log or an API response.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { matchHost } from "@innbot/connectors";
import { EV, type ConnectorManifest } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, tenant } from "../db/scope";
import { env } from "../env";
import { safeFetch } from "../lib/egress";
import { actor, asSystem, withActor } from "../lib/tenant";
import { send } from "../inngest/client";
import { getPackageRow, getVersion } from "./connectors";
import { deleteSecret, readSecret, setSecret } from "./secrets";

type Cred = ConnectorManifest["credentials"][number];
type OAuthAttach = Extract<Cred["attach"], { type: "oauth" }>;
export interface TokenSet {
  access_token: string;
  refresh_token?: string;
  expires_at?: number; // epoch ms
}

export const OAUTH_SUFFIX = "__OAUTH";
const STATE_TTL_MS = 15 * 60_000;
const REFRESH_MARGIN_MS = 60_000;

/** Where the user's token set is kept (per account for multi-account packages). */
export const tokenSecretName = (cred: string, account?: string | null) =>
  account && account !== "default" ? `${cred}__${account.toUpperCase()}${OAUTH_SUFFIX}` : `${cred}${OAUTH_SUFFIX}`;

/** The redirect URL the user registers with the provider. */
export const callbackUrl = () => `${env.publicUrl.replace(/\/$/, "")}/api/connectors/oauth/callback`;

/** Credentials the user signs in for: OAuth that isn't app-only. */
export const authCodeCreds = (m: ConnectorManifest) =>
  m.credentials.filter((c): c is Cred & { attach: OAuthAttach } => c.attach.type === "oauth" && c.attach.grant !== "client_credentials");

const b64url = (b: Buffer) => b.toString("base64url");

const pickCred = (m: ConnectorManifest, name?: string) => {
  const creds = authCodeCreds(m);
  if (name) return creds.find((c) => c.name === name) ?? null;
  return creds.length === 1 ? creds[0]! : null;
};

/** What the user still has to provide before they can sign in. */
const missing = async (a: OAuthAttach) => {
  const out: string[] = [];
  if (!a.clientIdSecret) out.push("clientIdSecret in the manifest");
  else if (!(await readSecret(a.clientIdSecret))) out.push(a.clientIdSecret);
  if (a.clientSecretSecret && !(await readSecret(a.clientSecretSecret))) out.push(a.clientSecretSecret);
  return out;
};

export class SignInError extends Error {}

/**
 * Starts a sign-in: a single-use state with a PKCE verifier, and the provider's authorize URL. The
 * authorize URL comes from the manifest the user approved, so it only needs to be https.
 */
export const startSignIn = async (opts: { packageId: string; credential?: string; account?: string | null }) => {
  const pkg = await getPackageRow(opts.packageId);
  if (!pkg?.activeHash) throw new SignInError("That connector isn't active.");
  const v = await getVersion(pkg.id, pkg.activeHash);
  if (!v) throw new SignInError("That connector isn't active.");
  const cred = pickCred(v.manifest, opts.credential);
  if (!cred) {
    const names = authCodeCreds(v.manifest).map((c) => c.name);
    throw new SignInError(names.length ? `Name the credential to sign in for: ${names.join(", ")}.` : `${v.manifest.title} has no credential that uses OAuth sign-in.`);
  }
  const need = await missing(cred.attach);
  if (need.length) {
    throw new SignInError(
      `${v.manifest.title} needs the user's own OAuth app first. They create one with the provider, set its redirect URL to ${callbackUrl()}, ` +
        `then store ${need.join(" and ")} (ask with request_secret).`,
    );
  }
  let authorize: URL;
  try {
    authorize = new URL(cred.attach.authorizeUrl);
  } catch {
    throw new SignInError("The connector's authorize URL is invalid.");
  }
  if (authorize.protocol !== "https:") throw new SignInError("The connector's authorize URL must be https.");
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const a = actor();
  await db()
    .insert(schema.connectorOauthStates)
    .values({ ...tenant(), id: state, userId: a.userId, role: a.role, packageId: pkg.id, credential: cred.name, account: opts.account ?? null, codeVerifier: verifier });
  const q = authorize.searchParams;
  q.set("response_type", "code");
  q.set("client_id", (await readSecret(cred.attach.clientIdSecret!))!);
  q.set("redirect_uri", callbackUrl());
  if (cred.attach.scopes.length) q.set("scope", cred.attach.scopes.join(" "));
  q.set("state", state);
  q.set("code_challenge", challenge);
  q.set("code_challenge_method", "S256");
  for (const [k, val] of Object.entries(cred.attach.authorizeParams ?? {})) if (!q.has(k)) q.set(k, val);
  return { state, url: authorize.toString(), title: v.manifest.title, credential: cred.name, expiresAt: new Date(Date.now() + STATE_TTL_MS).toISOString() };
};

/** POSTs a form to the token URL (https, on the connector's hosts) and returns the token set. */
const tokenRequest = async (manifest: ConnectorManifest, a: OAuthAttach, form: URLSearchParams, fetchImpl: typeof fetch): Promise<TokenSet> => {
  let url: URL;
  try {
    url = new URL(a.tokenUrl);
  } catch {
    throw new SignInError("The connector's token URL is invalid.");
  }
  if (url.protocol !== "https:" || !matchHost(url, manifest.hosts)) throw new SignInError("The connector's token URL must be https on one of its hosts.");
  const id = a.clientIdSecret ? await readSecret(a.clientIdSecret) : null;
  const secret = a.clientSecretSecret ? await readSecret(a.clientSecretSecret) : null;
  if (!id) throw new SignInError(`${a.clientIdSecret ?? "The client id"} isn't set.`);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (a.tokenAuth === "basic") headers.authorization = `Basic ${Buffer.from(`${id}:${secret ?? ""}`).toString("base64")}`;
  else {
    form.set("client_id", id);
    if (secret) form.set("client_secret", secret);
  }
  const res = await fetchImpl(url, { method: "POST", headers, body: form.toString(), signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = Object.fromEntries(new URLSearchParams(text)); // a few providers answer form-encoded
  }
  if (!res.ok || typeof data.access_token !== "string") {
    // Only the provider's error code and description: never the body, which may carry tokens.
    const why = [data.error, data.error_description].filter((x) => typeof x === "string").join(": ");
    throw new SignInError(`The provider refused the token request${why ? ` (${why.slice(0, 200)})` : ` (HTTP ${res.status})`}.`);
  }
  const expiresIn = Number(data.expires_in);
  return {
    access_token: data.access_token,
    ...(typeof data.refresh_token === "string" ? { refresh_token: data.refresh_token } : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expires_at: Date.now() + expiresIn * 1000 } : {}),
  };
};

const outcomePage = (ok: boolean, message: string) => {
  const esc = message.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${ok ? "Signed in" : "Sign-in failed"}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0b0b0c;color:#e8e8e6;display:grid;place-items:center;height:100vh;margin:0}main{max-width:420px;padding:24px;text-align:center}h1{font-size:18px;font-weight:600;margin:0 0 8px}p{color:#a3a3a0;margin:0}</style>
<main><h1>${ok ? "You're signed in" : "Sign-in didn't finish"}</h1><p>${esc}</p></main>`;
};

/**
 * The provider's redirect back. No session here: the single-use state names who started it, so the
 * exchange runs as them. Returns an HTML page; it never shows a token.
 */
export const finishSignIn = async (q: { state?: string | null; code?: string | null; error?: string | null }, fetchImpl: typeof fetch = safeFetch as typeof fetch) => {
  if (!q.state) return { ok: false, html: outcomePage(false, "This link is missing its sign-in state. Start again from innbot.") };
  const row = await asSystem(async () => {
    const [r] = await db()
      .update(schema.connectorOauthStates)
      .set({ usedAt: new Date() })
      .where(and(eq(schema.connectorOauthStates.id, q.state!), isNull(schema.connectorOauthStates.usedAt)))
      .returning();
    return r ?? null;
  });
  const done = async (status: "signed_in" | "failed", error?: string) => {
    await send({ name: EV.connectorOAuthDone, data: { state: q.state, status, ...(error ? { error } : {}) } }).catch(() => {});
  };
  if (!row) return { ok: false, html: outcomePage(false, "This sign-in link was already used or isn't known. Start again from innbot.") };
  if (Date.now() - row.createdAt.getTime() > STATE_TTL_MS) {
    await done("failed", "The sign-in took longer than 15 minutes.");
    return { ok: false, html: outcomePage(false, "This sign-in link expired. Start again from innbot.") };
  }
  return withActor({ orgId: row.orgId, userId: row.userId, role: row.role }, async () => {
    try {
      if (q.error || !q.code) throw new SignInError(q.error === "access_denied" ? "You declined the sign-in." : `The provider said: ${String(q.error ?? "no code").slice(0, 100)}.`);
      const pkg = await getPackageRow(row.packageId);
      const v = pkg?.activeHash ? await getVersion(pkg.id, pkg.activeHash) : null;
      const cred = v ? authCodeCreds(v.manifest).find((c) => c.name === row.credential) : null;
      if (!v || !cred) throw new SignInError("That connector changed or was removed. Start again from innbot.");
      const form = new URLSearchParams({ grant_type: "authorization_code", code: q.code, redirect_uri: callbackUrl(), code_verifier: row.codeVerifier });
      const tokens = await tokenRequest(v.manifest, cred.attach, form, fetchImpl);
      await setSecret(tokenSecretName(row.credential, row.account), JSON.stringify(tokens), "oauth");
      await done("signed_in");
      return { ok: true, html: outcomePage(true, `${v.manifest.title} is connected. You can close this tab.`) };
    } catch (err) {
      const msg = err instanceof SignInError ? err.message : "Something went wrong finishing the sign-in.";
      if (!(err instanceof SignInError)) console.error("[oauth] callback:", (err as Error).message);
      await done("failed", msg);
      return { ok: false, html: outcomePage(false, msg) };
    }
  });
};

/**
 * The current user's access token for a credential, refreshed when it's about to expire. Null when
 * they haven't signed in (or the refresh was refused: they sign in again).
 */
export const getUserToken = async (manifest: ConnectorManifest, credName: string, account?: string | null, fetchImpl: typeof fetch = safeFetch as typeof fetch): Promise<string | null> => {
  const cred = authCodeCreds(manifest).find((c) => c.name === credName);
  if (!cred) return null;
  const name = tokenSecretName(credName, account);
  const raw = await readSecret(name);
  if (!raw) return null;
  let t: TokenSet;
  try {
    t = JSON.parse(raw) as TokenSet;
  } catch {
    return null;
  }
  if (!t.expires_at || t.expires_at - REFRESH_MARGIN_MS > Date.now()) return t.access_token;
  if (!t.refresh_token) return null;
  try {
    const next = await tokenRequest(manifest, cred.attach, new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.refresh_token }), fetchImpl);
    const merged: TokenSet = { ...next, refresh_token: next.refresh_token ?? t.refresh_token };
    await setSecret(name, JSON.stringify(merged), "oauth-refresh");
    return merged.access_token;
  } catch (err) {
    console.warn(`[oauth] refresh for ${credName} failed: ${(err as Error).message}`);
    return null;
  }
};

/** Per credential: where they sign in, whether the OAuth app is set up, and whether they're signed in. */
export const signInStatus = async (packageId: string) => {
  const pkg = await getPackageRow(packageId);
  const hash = pkg?.activeHash ?? pkg?.draftHash;
  const v = pkg && hash ? await getVersion(pkg.id, hash) : null;
  if (!v) return [];
  return Promise.all(
    authCodeCreds(v.manifest).map(async (c) => {
      const raw = await readSecret(tokenSecretName(c.name));
      let expiresAt: string | null = null;
      if (raw) {
        try {
          const t = JSON.parse(raw) as TokenSet;
          expiresAt = t.expires_at ? new Date(t.expires_at).toISOString() : null;
        } catch {
          /* unreadable: treated as signed in until a call says otherwise */
        }
      }
      const needs = await missing(c.attach);
      let at = c.attach.authorizeUrl;
      try {
        at = new URL(c.attach.authorizeUrl).host;
      } catch {
        /* shown as written */
      }
      return { credential: c.name, at, ready: needs.length === 0, signedIn: !!raw, expiresAt, needs };
    }),
  );
};

export const signOut = (credential: string, account?: string | null) => deleteSecret(tokenSecretName(credential, account));

/** Used by tests: the states table, scoped. */
export const stateRow = (state: string) => db().select().from(schema.connectorOauthStates).where(inWs(schema.connectorOauthStates, eq(schema.connectorOauthStates.id, state)));
