// Secrets are write-only (§5.4): stored encrypted, never returned by the API, never logged.
import { eq } from "drizzle-orm";
import type { SecretMeta } from "@innbot/shared";
import { db, schema } from "../db/client";
import { decrypt, encrypt } from "../lib/crypto";
import { appendLedger } from "../lib/ledger";

export const listSecrets = async (): Promise<SecretMeta[]> =>
  (await db().select().from(schema.secrets).orderBy(schema.secrets.name)).map((s) => ({
    name: s.name,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  }));

export const setSecret = async (name: string, value: string, actor = "user"): Promise<SecretMeta> => {
  const ciphertext = encrypt(value);
  const [row] = await db()
    .insert(schema.secrets)
    .values({ name, ciphertext })
    .onConflictDoUpdate({ target: schema.secrets.name, set: { ciphertext, updatedAt: new Date() } })
    .returning();
  await appendLedger({ kind: "secret", summary: `Secret ${name} set`, actor, ref: { type: "secret", id: name } });
  return { name: row!.name, createdAt: row!.createdAt.toISOString(), updatedAt: row!.updatedAt.toISOString() };
};

export const deleteSecret = async (name: string) => {
  const rows = await db().delete(schema.secrets).where(eq(schema.secrets.name, name)).returning();
  if (rows.length) await appendLedger({ kind: "secret", summary: `Secret ${name} removed`, actor: "user", ref: { type: "secret", id: name } });
  return rows.length > 0;
};

/** Host-side only. Never pass the result to a model, a log or an API response. */
export const readSecret = async (name: string): Promise<string | null> => {
  const [row] = await db().select().from(schema.secrets).where(eq(schema.secrets.name, name));
  if (!row) return null;
  try {
    return decrypt(row.ciphertext);
  } catch {
    return null;
  }
};

/** Every stored secret value, for redaction. */
export const allSecretValues = async () => {
  const rows = await db().select().from(schema.secrets);
  const out: { name: string; value: string }[] = [];
  for (const r of rows) {
    try {
      out.push({ name: r.name, value: decrypt(r.ciphertext) });
    } catch {
      /* skip */
    }
  }
  return out;
};
