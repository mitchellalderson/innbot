// Helpers for writing seed manifests compactly. Each seed directory holds tools/*.lua, optional
// lib/*.lua and a fixtures.json; the manifest and the examples its fixtures cover live in a group file.
import type { ConnectorManifest, ConnectorToolDecl } from "@innbot/shared";
import type { SeedPackage } from "./index";

export const defaultLimits = { timeoutMs: 20_000, memoryMb: 64, maxResponseBytes: 1_000_000 };

type Schema = Record<string, unknown>;
const obj = (properties: Schema, required: string[] = []): Schema => ({ type: "object", properties, required });

/** A read that returns other people's content (posts, comments, CRM notes): untrusted text. */
export const readUntrusted = (name: string, description: string, properties: Schema, required: string[] = []): ConnectorToolDecl => ({
  name,
  description,
  effect: "read",
  untrusted: true,
  idempotent: true,
  movesMoney: false,
  input: obj(properties, required),
});

/** A read of numbers or your own account's metadata. Free text inside is still marked untrusted when it could come from anyone. */
export const readOwn = (name: string, description: string, properties: Schema, required: string[] = []): ConnectorToolDecl => ({
  ...readUntrusted(name, description, properties, required),
  untrusted: false,
});

/** Posting, scheduling, creating or updating. Asks before running unless granted. */
export const write = (
  name: string,
  description: string,
  properties: Schema,
  required: string[] = [],
  opts: { idempotent?: boolean } = {},
): ConnectorToolDecl => ({
  name,
  description,
  effect: "write",
  untrusted: false,
  idempotent: opts.idempotent ?? false,
  movesMoney: false,
  input: obj(properties, required),
});

export const limit = (max = 50, def = 10) => ({ type: "integer", minimum: 1, maximum: max, default: def });

/** One seed: its manifest, the directory its files live in, and the calls its fixtures cover. */
export interface SeedEntry {
  manifest: ConnectorManifest;
  dir?: string;
  examples: SeedPackage["examples"];
}
