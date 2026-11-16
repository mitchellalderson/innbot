import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`./harness/${name}`, import.meta.url), "utf8");

let cache: Record<string, string> | null = null;

/** The Lua harness: json.lua, innbot.lua and run.lua, keyed by file name. */
export function harnessFiles(): Record<"json.lua" | "innbot.lua" | "run.lua", string> {
  cache ??= { "json.lua": read("json.lua"), "innbot.lua": read("innbot.lua"), "run.lua": read("run.lua") };
  return { ...cache } as Record<"json.lua" | "innbot.lua" | "run.lua", string>;
}

/** run.lua prints this line, then one line of JSON. */
export const RESULT_MARKER = "@@INNBOT_RESULT@@";

export interface ResultEnvelope {
  ok: boolean;
  output: unknown;
  error: string | null;
  logs: string[];
  storage: Record<string, unknown>;
  httpCalls: number;
}

/** Reads the envelope from run.lua stdout, or null if the marker is missing or the JSON is bad. */
export function parseEnvelope(stdout: string): ResultEnvelope | null {
  const at = stdout.lastIndexOf(RESULT_MARKER);
  if (at === -1) return null;
  const line = stdout.slice(at + RESULT_MARKER.length).trim().split("\n")[0];
  if (!line) return null;
  try {
    return normaliseEnvelope(JSON.parse(line));
  } catch {
    return null;
  }
}

export function normaliseEnvelope(raw: any): ResultEnvelope {
  const storage = raw?.storage && typeof raw.storage === "object" && !Array.isArray(raw.storage) ? raw.storage : {};
  return {
    ok: raw?.ok === true,
    output: raw?.output === undefined ? null : raw.output,
    error: typeof raw?.error === "string" ? raw.error : raw?.ok === true ? null : "Tool failed",
    logs: Array.isArray(raw?.logs) ? raw.logs.map(String) : [],
    storage,
    httpCalls: typeof raw?.httpCalls === "number" ? raw.httpCalls : 0,
  };
}
