// Secrets at rest: AES-256-GCM with a key derived from SECRETS_KEY. Values never leave the host
// except to the place that needs them (a model client, a connector bridge).
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";

// Format v2 (accounts): each ciphertext is bound to its row with AES-GCM additional data
// `v2|<orgId>|<scope>|<ownerUserId>|<name>|<dekId>`, so a value copied to another row, user or workspace
// fails to decrypt (docs/research/accounts-and-orgs.md §11).
//
// Key seam: `Keyring` hands out the data key (DEK) for a scope and finds one by id. Phase 1 has one key,
// "k0", derived from SECRETS_KEY for every scope. Later phases swap in per-workspace and per-member DEKs
// wrapped by a KMS key-encryption key, stored in a `secretKeys` table; the ciphertext format already
// names its DEK, so rows re-encrypt scope by scope with no format change.
//
// v1 (one key, no AAD) is read only to re-encrypt old rows at boot (services/secrets.ts).

export interface DataKey {
  id: string;
  key: Buffer;
}

export interface SecretScope {
  orgId: string;
  /** "user" in phase 1; "org" secrets come later. */
  scope: "user" | "org";
  ownerUserId: string;
  name: string;
}

export interface Keyring {
  /** The key new ciphertext for this scope is written with. */
  current(scope: SecretScope): DataKey;
  /** A key by id, to read existing ciphertext. */
  byId(id: string): DataKey | null;
}

/** Phase 1: one key from SECRETS_KEY for every scope. */
export const envKeyring = (raw: string): Keyring => {
  const k0: DataKey = { id: "k0", key: scryptSync(raw, "innbot-secrets-v1", 32) };
  return { current: () => k0, byId: (id) => (id === k0.id ? k0 : null) };
};

let keyring: Keyring | null = null;
let legacyKey: Buffer | null = null;
export const setSecretsKey = (raw: string) => {
  keyring = envKeyring(raw);
  legacyKey = scryptSync(raw, "innbot-secrets-v1", 32);
};
export const setKeyring = (k: Keyring) => {
  keyring = k;
};
const ring = () => {
  if (!keyring) throw new Error("SECRETS_KEY not set");
  return keyring;
};

const aadFor = (s: SecretScope, dekId: string) => Buffer.from(["v2", s.orgId, s.scope, s.ownerUserId, s.name, dekId].join("|"), "utf8");

/** Encrypts a secret value bound to its row. */
export const encrypt = (plain: string, scope: SecretScope): string => {
  const dek = ring().current(scope);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", dek.key, iv);
  c.setAAD(aadFor(scope, dek.id));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v2", dek.id, iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(":");
};

/** Decrypts a v2 value. Throws if it was not written for exactly this row (workspace, owner, name). */
export const decrypt = (blob: string, scope: SecretScope): string => {
  const [v, dekId, iv, tag, body] = blob.split(":");
  if (v !== "v2" || !dekId || !iv || !tag || !body) throw new Error("Bad secret format");
  const dek = ring().byId(dekId);
  if (!dek) throw new Error("Unknown secret key");
  const d = createDecipheriv("aes-256-gcm", dek.key, Buffer.from(iv, "base64"));
  d.setAAD(aadFor(scope, dek.id));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
};

export const isLegacy = (blob: string) => blob.startsWith("v1:");

/** Reads a v1 value (before accounts). Only for the one-time re-encrypt. */
export const decryptLegacy = (blob: string): string => {
  const [v, iv, tag, body] = blob.split(":");
  if (v !== "v1" || !iv || !tag || !body || !legacyKey) throw new Error("Bad secret format");
  const d = createDecipheriv("aes-256-gcm", legacyKey, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
};

/** Writes a v1 value. Tests only (the migration path). */
export const encryptLegacy = (plain: string): string => {
  if (!legacyKey) throw new Error("SECRETS_KEY not set");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", legacyKey, iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(":");
};

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Stable JSON: object keys sorted, so equal values hash equally. */
export const canonical = (v: unknown): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((key) => o[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(o[key])}`)
    .join(",")}}`;
};

/** A masked key a service echoes back, like `ck_**3pNe` or `sk-••••abcd`. */
// Needs a key-like prefix right before the mask, so markdown like **bold** is left alone.
const MASKED_KEY = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{2,16}(?:\*{2,}|•{2,})[A-Za-z0-9_-]{2,8}(?![A-Za-z0-9_*-])/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replace any known secret value in text with [secret NAME]. Services often echo part of a key back
 * ("Invalid API key: ck_**3pNe"), so masked keys and a secret's first or last characters go too:
 * telling the model "it ends in 3pNe" is still telling it something about the key.
 */
export const redact = (text: string, values: { name: string; value: string }[]) => {
  let out = text;
  for (const { name, value } of values) {
    if (value.length < 4) continue;
    out = out.split(value).join(`[secret ${name}]`);
    // The same value inside serialized JSON (quotes, backslashes, newlines escaped), e.g. a PEM key.
    const escaped = JSON.stringify(value).slice(1, -1);
    if (escaped !== value) out = out.split(escaped).join(`[secret ${name}]`);
  }
  out = out.replace(MASKED_KEY, "[masked key]");
  for (const { name, value } of values) {
    if (value.length < 12) continue;
    // Its last 4 or first 8 characters on their own (word-bounded, so ordinary words survive).
    for (const part of [value.slice(-4), value.slice(0, 8)]) {
      if (!/^[A-Za-z0-9_-]+$/.test(part)) continue;
      out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(part)}(?![A-Za-z0-9_-])`, "g"), `[secret ${name}]`);
    }
  }
  return out;
};
