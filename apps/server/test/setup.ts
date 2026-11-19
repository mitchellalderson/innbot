// Every test runs as the local owner unless it says otherwise, and every DB query is checked by the
// tenant guard: a query on a tenant table with no org_id predicate fails the file.
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { afterAll, expect } from "vitest";
import * as schema from "../src/db/schema";
import { installQueryGuard } from "../src/db/scope";
import { setSecretsKey } from "../src/lib/crypto";
import { LOCAL_ACTOR, setTestActor } from "../src/lib/tenant";
import { bus } from "../src/lib/bus";

setTestActor(LOCAL_ACTOR);
// Live events never leave a test: with a Dev Server running, they'd reach the real app's browser
// (tests act as the same local user). Tests that check events install their own publisher.
bus.setPublisher(async () => {});
setSecretsKey("test-secrets-key-test-secrets-key");
const tables = Object.values(schema).filter((t) => is(t, PgTable)).map((t) => getTableName(t as PgTable));
const violations = installQueryGuard(tables);

afterAll(() => {
  expect(violations, "tenant queries without an org_id predicate").toEqual([]);
});
