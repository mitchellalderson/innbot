// Secrets at rest: AES-256-GCM with a key derived from SECRETS_KEY. Values never leave the host
// except to the place that needs them (a model client, a connector bridge).
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";

let key: Buffer | null = null;
export const setSecretsKey = (raw: string) => {
  key = scryptSync(raw, "innbot-secrets-v1", 32);
};
const k = () => {
  if (!key) throw new Error("SECRETS_KEY not set");
  return key;
};

export const encrypt = (plain: string): string => {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(":");
};

export const decrypt = (blob: string): string => {
  const [v, iv, tag, body] = blob.split(":");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("Bad secret format");
  const d = createDecipheriv("aes-256-gcm", k(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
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

/** Replace any known secret value in text with [secret NAME]. */
export const redact = (text: string, values: { name: string; value: string }[]) => {
  let out = text;
  for (const { name, value } of values) {
    if (value.length >= 4) out = out.split(value).join(`[secret ${name}]`);
  }
  return out;
};
