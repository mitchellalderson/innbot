import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import { migrate as migratePg } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema";
import { guardQuery } from "./scope";
import { asSystem } from "../lib/tenant";

/** Every query passes the tenant guard (a no-op unless a test installed it). */
const logger = { logQuery: (query: string) => guardQuery(query) };

export type DB = PgliteDatabase<typeof schema>;

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

let current: DB | null = null;

/** The process-wide database. Call initDb() first. */
export const db = (): DB => {
  if (!current) throw new Error("Database not initialised");
  return current;
};

/** Tests: use an already-migrated database. */
export const setDbForTests = (d: DB) => {
  current = d;
};

/**
 * Opens the database and runs migrations. `url` empty = PGlite file at `dataDir`;
 * "memory://" = in-memory PGlite (tests); otherwise a Postgres URL.
 */
export const initDb = async (opts: { url: string; dataDir?: string; migrate?: boolean }): Promise<DB> => {
  if (opts.url && !opts.url.startsWith("memory://")) {
    const client = postgres(opts.url, { max: 10 });
    const d = drizzlePg(client, { schema, logger });
    // A worker beside a web process leaves migrations to the web process (INNBOT_ROLE=worker).
    if (opts.migrate !== false) await asSystem(() => migratePg(d, { migrationsFolder }));
    current = d as unknown as DB;
    return current;
  }
  let client: PGlite;
  if (opts.url.startsWith("memory://")) {
    client = new PGlite();
  } else {
    const dir = opts.dataDir!;
    mkdirSync(dir, { recursive: true });
    client = new PGlite(dir);
  }
  const d = drizzlePglite(client, { schema, logger });
  await asSystem(() => migratePglite(d, { migrationsFolder }));
  current = d;
  return d;
};

export { schema };
