// Pure helpers for MCP server setup (§13), shared so the web's review screen and the server's checks
// agree: parse a pasted Claude-style config, and spot values that look like keys so they are offered
// as secrets instead of being stored in plain config. Additive.
import type { McpAuth } from "./domain";

/** A server found in pasted config, before anything is saved. */
export interface McpDraft {
  name: string;
  url: string;
  auth: McpAuth;
  /** Key-like values found in the config, to be saved as secrets under `name`. Never stored in config. */
  secrets: { name: string; value: string; from: string }[];
  /** Plain sentences: what can't be used as given. */
  problems: string[];
}

const KEY_NAME = /(key|token|secret|password|passwd|auth|bearer|credential|api[-_]?key|access)/i;
const KEY_PREFIX = /^(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abpr]|glpat|ntn|secret|pat|key|AKIA|ya29|eyJ)[-_.A-Za-z0-9]{6,}/;

/**
 * Whether a value looks like a credential. `name` is the header, query parameter or env var it sits
 * under, when there is one. Errs on the side of offering a secret.
 */
export const looksLikeKey = (value: string, name = ""): boolean => {
  const v = value.trim().replace(/^(bearer|token|basic)\s+/i, "");
  if (!v) return false;
  if (KEY_PREFIX.test(v)) return true;
  if (KEY_NAME.test(name) && v.length >= 8) return true;
  // Long, dense, mixed strings with no spaces: likely random.
  return v.length >= 24 && !/\s/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v) && !/^https?:/i.test(v);
};

/** Query parameters of a URL whose values look like keys. */
export const keysInUrl = (url: string): string[] => {
  try {
    const u = new URL(url);
    return [...u.searchParams.entries()].filter(([k, v]) => looksLikeKey(v, k)).map(([k]) => k);
  } catch {
    return [];
  }
};

/** A server name (prefixes its tools): lowercase letters, digits and underscores. */
export const mcpServerName = (raw: string) =>
  raw.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").replace(/_+$/, "").slice(0, 24) || "server";

const secretNameFor = (server: string, what: string) =>
  `${server}_${what}`.toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^[^A-Z]+/, "").replace(/_+/g, "_").slice(0, 64);

/**
 * Reads pasted config: `{ "mcpServers": { name: { url, headers?, type? } } }` (Claude Desktop / Code
 * style), a bare `{ name: {...} }` map, or one `{ url, ... }` object. Key-like header values become
 * secret offers and the auth points at them. Local (command) servers and other transports are listed
 * with a problem, not dropped silently.
 */
export const parseMcpConfig = (text: string): { drafts: McpDraft[]; error: string | null } => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    const t = text.trim();
    if (/^https?:\/\//i.test(t) && !/\s/.test(t)) json = { url: t };
    else return { drafts: [], error: "That isn't valid JSON or a URL." };
  }
  if (!json || typeof json !== "object") return { drafts: [], error: "Expected an object with mcpServers." };
  const obj = json as Record<string, unknown>;
  let entries: [string, unknown][];
  if (obj.mcpServers && typeof obj.mcpServers === "object") entries = Object.entries(obj.mcpServers as object);
  else if (typeof obj.url === "string" || typeof obj.command === "string") entries = [[typeof obj.name === "string" ? obj.name : hostName(obj.url), obj]];
  else entries = Object.entries(obj);
  if (entries.length === 0) return { drafts: [], error: "No servers found." };

  const drafts = entries.map(([rawName, raw]): McpDraft => {
    const name = mcpServerName(rawName);
    const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const problems: string[] = [];
    const secrets: McpDraft["secrets"] = [];
    let auth: McpAuth = { type: "none" };
    const url = typeof e.url === "string" ? e.url : typeof e.serverUrl === "string" ? e.serverUrl : "";
    if (typeof e.command === "string") problems.push("Runs a program on this computer. Only remote servers (a URL) are supported.");
    else if (!url) problems.push("Has no URL.");
    const type = typeof e.type === "string" ? e.type.toLowerCase() : typeof e.transport === "string" ? e.transport.toLowerCase() : "";
    if (type === "sse") problems.push("Uses the older SSE transport. Use the server's Streamable HTTP URL (often ending in /mcp).");
    else if (type && !["http", "streamable-http", "streamable_http", "streamablehttp"].includes(type) && typeof e.command !== "string") problems.push(`Transport "${type}" isn't supported.`);

    const headers = (e.headers && typeof e.headers === "object" ? e.headers : {}) as Record<string, unknown>;
    for (const [h, v] of Object.entries(headers)) {
      if (typeof v !== "string") continue;
      const lower = h.toLowerCase();
      const value = lower === "authorization" ? v.replace(/^bearer\s+/i, "") : v;
      if (/\$\{[^}]+\}/.test(value)) {
        // "${NOTION_TOKEN}": already a reference; point at a secret of that name.
        const ref = secretNameFor("", value.replace(/.*\$\{([^}]+)\}.*/, "$1"));
        auth = lower === "authorization" ? { type: "bearer", secret: ref } : { type: "header", header: h, secret: ref };
        continue;
      }
      if (lower === "authorization" || looksLikeKey(v, h)) {
        const secretName = secretNameFor(name, lower === "authorization" ? "token" : lower.replace(/^x-/, ""));
        secrets.push({ name: secretName, value, from: `${h} header` });
        if (auth.type !== "none") problems.push(`Only one credential is supported; ${h} was left out.`);
        else auth = lower === "authorization" ? { type: "bearer", secret: secretName } : { type: "header", header: h, secret: secretName };
      } else {
        problems.push(`Header ${h} isn't supported and was left out.`);
      }
    }
    if (keysInUrl(url).length) problems.push(`The URL carries a key (${keysInUrl(url).join(", ")}). Remove it and use a header with a secret.`);
    if (auth.type === "none" && (e.oauth === true || (e.auth as { type?: string } | undefined)?.type === "oauth")) auth = { type: "oauth" };
    return { name, url, auth, secrets, problems };
  });
  return { drafts, error: null };
};

const hostName = (url: unknown) => {
  try {
    return new URL(String(url)).hostname.replace(/^(www|mcp|api)\./, "").split(".")[0] ?? "server";
  } catch {
    return "server";
  }
};

/** The effect an MCP tool gets from its annotations (§3.4): when the server says nothing, it asks. */
export const mcpEffect = (a?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null): "read" | "write" | "destructive" =>
  a?.readOnlyHint === true ? "read" : a?.destructiveHint === true ? "destructive" : "write";

// ---------- SKILL.md ----------

/** Splits a SKILL.md into its front matter (name, description) and body, like the SDK does. */
export const parseSkillMd = (text: string): { name: string; description: string; body: string } | { error: string } => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.trimStart());
  if (!m) return { error: "Start with front matter: ---, name: …, description: …, ---." };
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0 && !/^\s/.test(line)) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  if (!fields.name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(fields.name)) return { error: "The name must be lowercase letters, digits and hyphens." };
  if (!fields.description) return { error: "Add a description: what it's for and when to open it." };
  return { name: fields.name, description: fields.description, body: m[2]!.trim() };
};

export const renderSkillMd = (s: { name: string; description: string; body: string }) =>
  `---\nname: ${s.name}\ndescription: ${s.description.replace(/\n/g, " ")}\n---\n\n${s.body.trim()}\n`;
