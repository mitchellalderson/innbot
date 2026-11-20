// Secrets are write-only (§5.4): stored encrypted, never returned by the API, never logged.
// Per user (§13: everyone brings their own keys): each row belongs to (workspace, owner, name), and its
// ciphertext is bound to exactly that row (lib/crypto.ts, v2 with AAD).
import { eq, like, sql } from "drizzle-orm";
import type { SecretMeta } from "@innbot/shared";
import { db, schema } from "../db/client";
import { and, inArray, isNotNull } from "drizzle-orm";
import { inWs, isAdmin, mine, TEAM_OWNER } from "../db/scope";
import { decrypt, decryptLegacy, encrypt, isLegacy, type SecretScope } from "../lib/crypto";
import { appendLedger } from "../lib/ledger";
import { env } from "../env";
import { asSystem, me, ws } from "../lib/tenant";

const t = schema.secrets;
type Row = typeof t.$inferSelect;
const scopeOf = (r: Pick<Row, "orgId" | "ownerUserId" | "name">): SecretScope => ({ orgId: r.orgId, scope: "user", ownerUserId: r.ownerUserId, name: r.name });
const open = (r: Row): string | null => {
  try {
    return decrypt(r.ciphertext, scopeOf(r));
  } catch {
    return null;
  }
};

/**
 * Names a connector uses for its OAuth app (client id and secret). An admin's are the workspace's: a
 * connector is built once and everyone signs in with the same app, each to their own account.
 */
export const appCredentialNames = async (): Promise<Set<string>> => {
  const p = schema.connectorPackages;
  const v = schema.connectorVersions;
  const pkgs = await db().select({ id: p.id, hash: p.activeHash, draft: p.draftHash }).from(p).where(inWs(p, isNotNull(p.activeHash)));
  const hashes = pkgs.flatMap((x) => [x.hash, x.draft]).filter((h): h is string => !!h);
  const out = new Set<string>();
  if (!hashes.length) return out;
  for (const r of await db().select({ manifest: v.manifest }).from(v).where(inWs(v, inArray(v.hash, hashes)))) {
    for (const c of r.manifest.credentials) {
      if (c.attach.type !== "oauth") continue;
      if (c.attach.clientIdSecret) out.add(c.attach.clientIdSecret);
      if (c.attach.clientSecretSecret) out.add(c.attach.clientSecretSecret);
    }
  }
  return out;
};

/** Yours, plus the workspace's shared ones (a connector's OAuth app). */
export const listSecrets = async (): Promise<SecretMeta[]> =>
  (await db().select().from(t).where(inWs(t, sql`${t.ownerUserId} in (${me()}, ${TEAM_OWNER})`)).orderBy(t.name)).map((s) => ({
    name: s.name,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    ...(s.ownerUserId === TEAM_OWNER ? { shared: true } : {}),
  }));

export const setSecret = async (name: string, value: string, actor = "user"): Promise<SecretMeta> => {
  // An admin setting a connector's OAuth app credential sets it for the whole workspace.
  const shared = !name.endsWith("__OAUTH") && isAdmin() && (await appCredentialNames()).has(name);
  const key = { orgId: ws(), ownerUserId: shared ? TEAM_OWNER : me(), name };
  const ciphertext = encrypt(value, { ...key, scope: "user" });
  const [row] = await db()
    .insert(t)
    .values({ ...key, ciphertext })
    .onConflictDoUpdate({ target: [t.orgId, t.ownerUserId, t.name], set: { ciphertext, updatedAt: new Date() } })
    .returning();
  // A token refresh isn't a change worth a ledger line; signing in is.
  if (actor !== "oauth-refresh") await appendLedger({ kind: "secret", summary: name.endsWith("__OAUTH") ? `Signed in: ${name.slice(0, -7)}` : `Secret ${name} set${shared ? " for the workspace" : ""}`, actor, ref: { type: "secret", id: name } });
  // A personal copy would hide the shared one from its owner.
  if (shared) await db().delete(t).where(mine(t, eq(t.name, name)));
  return { name: row!.name, createdAt: row!.createdAt.toISOString(), updatedAt: row!.updatedAt.toISOString(), ...(shared ? { shared: true } : {}) };
};

export const deleteSecret = async (name: string) => {
  let rows = await db().delete(t).where(mine(t, eq(t.name, name))).returning();
  // A shared one (a connector's OAuth app): admins only.
  if (!rows.length && isAdmin()) rows = await db().delete(t).where(inWs(t, eq(t.ownerUserId, TEAM_OWNER), eq(t.name, name))).returning();
  if (rows.length) await appendLedger({ kind: "secret", summary: `Secret ${name} removed`, actor: "user", ref: { type: "secret", id: name } });
  return rows.length > 0;
};

/**
 * Host-side only. The initiator's own secret, else the workspace's shared one (a connector's OAuth
 * app). Never pass the result to a model, a log or an API response.
 */
export const readSecret = async (name: string): Promise<string | null> => {
  const [row] = await db().select().from(t).where(mine(t, eq(t.name, name)));
  if (row) return open(row);
  if (name.endsWith("__OAUTH")) return null; // sign-ins are always personal
  const [shared] = await db().select().from(t).where(inWs(t, eq(t.ownerUserId, TEAM_OWNER), eq(t.name, name)));
  return shared ? open(shared) : null;
};

/**
 * Once, for workspaces from before OAuth apps were shared: an admin's own copies of connector app
 * credentials become the workspace's (re-encrypted for it), unless the workspace already has them.
 */
export const shareAppCredentials = async () => {
  if (!isAdmin()) return 0;
  const names = [...(await appCredentialNames())];
  if (!names.length) return 0;
  let moved = 0;
  for (const r of await db().select().from(t).where(mine(t, inArray(t.name, names)))) {
    const [has] = await db().select({ name: t.name }).from(t).where(inWs(t, eq(t.ownerUserId, TEAM_OWNER), eq(t.name, r.name)));
    const value = open(r);
    if (has || value === null) continue;
    const key = { orgId: r.orgId, ownerUserId: TEAM_OWNER, name: r.name };
    await db().insert(t).values({ ...key, ciphertext: encrypt(value, { ...key, scope: "user" }) }).onConflictDoNothing();
    await db().delete(t).where(and(eq(t.orgId, r.orgId), eq(t.ownerUserId, r.ownerUserId), eq(t.name, r.name)));
    moved++;
  }
  if (moved) await appendLedger({ kind: "secret", summary: `Shared ${moved} connector app ${moved === 1 ? "credential" : "credentials"} with the workspace`, actor: "innbot" });
  return moved;
};

/** Every secret value in the workspace, for redaction (§7: redaction covers the whole workspace). */
export const allSecretValues = async () => {
  const rows = await db().select().from(t).where(inWs(t));
  const out: { name: string; value: string }[] = [];
  for (const r of rows) {
    const value = open(r);
    if (value === null) continue;
    out.push({ name: r.name, value });
    // OAuth sign-ins are stored as a JSON token set: redact the tokens inside it too.
    if (r.name.endsWith("__OAUTH")) {
      try {
        const t = JSON.parse(value) as { access_token?: unknown; refresh_token?: unknown };
        for (const k of ["access_token", "refresh_token"] as const) if (typeof t[k] === "string") out.push({ name: r.name, value: t[k] as string });
      } catch {
        /* not JSON: the whole value is already covered */
      }
    }
  }
  // Server-held connector keys are redacted like anyone's own.
  if (env.composioApiKey) out.push({ name: "COMPOSIO_API_KEY", value: env.composioApiKey });
  return out;
};

/** Names the host keeps for OAuth sign-ins; nobody sets them by hand. */
export const isReservedSecretName = (name: string) => name.endsWith("__OAUTH");

/**
 * One-time upgrade at boot: rows written before accounts (v1, no AAD) are re-encrypted as v2, bound to
 * the row they sit in (migration 0009 put them in ws_local / usr_local). Returns how many changed.
 */
export const reencryptLegacySecrets = () =>
  asSystem(async () => {
    const rows = await db().select().from(t).where(like(t.ciphertext, "v1:%"));
    let n = 0;
    for (const r of rows) {
      if (!isLegacy(r.ciphertext)) continue;
      let plain: string;
      try {
        plain = decryptLegacy(r.ciphertext);
      } catch {
        console.warn(`[secrets] ${r.name}: can't read the old value (was SECRETS_KEY changed?); leaving it`);
        continue;
      }
      const ciphertext = encrypt(plain, scopeOf(r));
      await db().update(t).set({ ciphertext }).where(eq(t.ciphertext, r.ciphertext));
      n++;
    }
    return n;
  });
