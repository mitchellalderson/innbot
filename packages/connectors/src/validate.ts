import { createHash } from "node:crypto";
import { ConnectorManifest, type ActivationPlan } from "@innbot/shared";
import { hostSpecProblem, matchHost, parseHostSpec } from "./hosts";

export interface ValidationIssue {
  code:
    | "manifest_invalid"
    | "host_invalid"
    | "host_duplicate"
    | "credential_invalid"
    | "credential_host"
    | "tool_duplicate"
    | "tool_file_missing"
    | "watch_invalid"
    | "watch_file_missing"
    | "file_unexpected"
    | "file_too_large"
    | "secret_literal"
    | "forbidden_api"
    | "auth_header"
    | "moves_money"
    | "looks_like_money"
    | "unused_file";
  message: string;
  /** "manifest.hosts[0]", "tools/search.lua:12" */
  path?: string;
}

export interface ValidationResult {
  ok: boolean;
  /** Parsed manifest (defaults applied), or null when the manifest did not parse. */
  manifest: ConnectorManifest | null;
  /** Blocking. The package cannot be tested or activated while any remain. */
  errors: ValidationIssue[];
  /** Shown on the card, not blocking. */
  warnings: ValidationIssue[];
  /** Tools that move money or place trades: refused outright at call time and never testable. */
  movesMoney: string[];
}

export const MAX_FILE_BYTES = 128 * 1024;
export const MAX_PACKAGE_BYTES = 512 * 1024;
const FILE_PATH = /^(tools|lib|watches)\/[a-z][a-z0-9_]{0,47}\.lua$/;
const WATCH_NAME = /^[a-z][a-z0-9_]{0,47}$/;
/** Watches poll no faster than once a minute. */
export const MIN_WATCH_INTERVAL_SECONDS = 60;
const CREDENTIAL_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Key-like literals. Matched against the raw source, comments included. */
const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "an OpenAI-style key", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}/ },
  { name: "an Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "a Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: "a Slack webhook URL", re: /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/ },
  { name: "a GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/ },
  { name: "an AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "a Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "a Stripe key", re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/ },
  { name: "a JWT", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { name: "a private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "a bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/ },
  { name: "a URL with a password", re: /\bhttps?:\/\/[^\s/"':@]+:[^\s/"'@]+@/ },
];

/** Long opaque string literals (hex/base64ish, no spaces) look like keys. */
const OPAQUE_LITERAL = /["']([A-Za-z0-9+/_=-]{32,})["']/g;

/** Lua calls tools may not make. Matched on source with comments and strings removed. */
const FORBIDDEN: { re: RegExp; message: string }[] = [
  { re: /\bos\s*\.\s*getenv\b/, message: "Reads environment variables (os.getenv). Name the credential in the manifest; the host attaches it." },
  { re: /\bos\s*\.\s*(execute|remove|rename|exit|tmpname|setlocale)\b/, message: "Uses os.$1. Tools have no access to processes or files." },
  { re: /\bio\s*\.\s*[a-z_]+/, message: "Uses the io library. Tools have no access to files or processes." },
  { re: /(?:^|[^.\w])(loadfile|dofile)\s*\(?/, message: "Uses $1. Tools cannot read files." },
  { re: /(?:^|[^.\w])(load|loadstring)\s*\(/, message: "Uses $1 to run generated code. Not allowed in tools." },
  { re: /\bpackage\s*\.\s*(loadlib|path|cpath|searchers|preload|loaded)\b/, message: "Uses package.$1. Tools can only require innbot, json and lib modules." },
  { re: /\bdebug\s*\.\s*[a-z_]+/, message: "Uses the debug library. Not allowed in tools." },
  { re: /\b(setmetatable|getmetatable)\s*\(\s*_G\b|\b_ENV\s*=|\brawset\s*\(\s*_G\b/, message: "Changes the tool environment. Not allowed." },
  { re: /\bcollectgarbage\b/, message: "Uses collectgarbage. Not allowed in tools." },
];

const AUTH_HEADER = /["']?\b(authorization|proxy-authorization|cookie|x-api-key)\b["']?\s*[\]]?\s*=/i;
const MONEY_WORDS = /(^|_)(pay|payment|payout|transfer|refund|charge|trade|buy|sell|order|withdraw|deposit|invoice)(_|$)/;

/** Strip Lua comments and string contents, keeping line breaks so positions stay right. */
export function stripLua(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  while (i < n) {
    const c = src[i]!;
    if (c === "-" && src[i + 1] === "-") {
      const long = /^--\[(=*)\[/.exec(src.slice(i, i + 64));
      if (long) {
        const close = "]" + long[1] + "]";
        const end = src.indexOf(close, i + long[0].length);
        const stop = end === -1 ? n : end + close.length;
        out += blank(src.slice(i, stop));
        i = stop;
      } else {
        const end = src.indexOf("\n", i);
        const stop = end === -1 ? n : end;
        out += blank(src.slice(i, stop));
        i = stop;
      }
      continue;
    }
    if (c === "[") {
      const long = /^\[(=*)\[/.exec(src.slice(i, i + 64));
      if (long) {
        const close = "]" + long[1] + "]";
        const end = src.indexOf(close, i + long[0].length);
        const stop = end === -1 ? n : end + close.length;
        out += '""' + blank(src.slice(i + 2, stop));
        i = stop;
        continue;
      }
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      out += c + blank(src.slice(i + 1, j)) + (j < n && src[j] === c ? c : "");
      i = j < n && src[j] === c ? j + 1 : j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function lineOf(src: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i++) if (src[i] === "\n") line++;
  return line;
}

/** Shannon entropy in bits per char. Keys sit well above 3.5; words and paths below. */
function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Checks Lua source for key-like literals and forbidden APIs. */
export function scanLuaSource(path: string, src: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const { name, re } of SECRET_PATTERNS) {
    const m = re.exec(src);
    if (m) {
      issues.push({
        code: "secret_literal",
        message: `Contains what looks like ${name}. Never put secret values in code; declare a credential by name and the host attaches it.`,
        path: `${path}:${lineOf(src, m.index)}`,
      });
    }
  }
  for (const m of src.matchAll(OPAQUE_LITERAL)) {
    const lit = m[1]!;
    const mixed = /[a-z]/.test(lit) && /[A-Z0-9]/.test(lit);
    const hex = /^[a-f0-9]{32,}$/i.test(lit);
    if ((mixed && entropy(lit) > 4.0) || (hex && entropy(lit) > 3.3)) {
      issues.push({
        code: "secret_literal",
        message: "Contains a long opaque string that looks like a key. Declare a credential by name instead.",
        path: `${path}:${lineOf(src, m.index ?? 0)}`,
      });
    }
  }
  const code = stripLua(src);
  for (const { re, message } of FORBIDDEN) {
    const m = re.exec(code);
    if (m) {
      issues.push({
        code: "forbidden_api",
        message: message.replace("$1", m[1] ?? ""),
        path: `${path}:${lineOf(code, m.index)}`,
      });
    }
  }
  const auth = AUTH_HEADER.exec(src);
  if (auth) {
    issues.push({
      code: "auth_header",
      message: `Sets the ${auth[1]} header itself. Declare a credential and pass its name as \`credential\`; the host attaches it.`,
      path: `${path}:${lineOf(src, auth.index)}`,
    });
  }
  return issues;
}

/**
 * Validates a package before it can be tested or activated. Blocking rules come from spec §3.1 and the
 * §3.5 lesson: exact hosts only, credentials by name only, no key literals, no env or file access.
 */
export function validatePackage(manifest: unknown, files: Record<string, string>): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const parsed = ConnectorManifest.safeParse(manifest);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({ code: "manifest_invalid", message: issue.message, path: ["manifest", ...issue.path].join(".") });
    }
    // Still scan files so the author sees everything at once.
    for (const [path, src] of Object.entries(files)) errors.push(...scanLuaSource(path, src));
    return { ok: false, manifest: null, errors, warnings, movesMoney: [] };
  }
  const m = parsed.data;

  // Hosts
  const seenHosts = new Set<string>();
  m.hosts.forEach((h, i) => {
    const problem = hostSpecProblem(h);
    if (problem) errors.push({ code: "host_invalid", message: problem, path: `manifest.hosts[${i}]` });
    if (seenHosts.has(h)) errors.push({ code: "host_duplicate", message: `Host "${h}" is listed twice.`, path: `manifest.hosts[${i}]` });
    seenHosts.add(h);
  });

  // Credentials
  const seenCreds = new Set<string>();
  m.credentials.forEach((c, i) => {
    const p = `manifest.credentials[${i}]`;
    if (!CREDENTIAL_NAME.test(c.name)) {
      errors.push({
        code: "credential_invalid",
        message: `Credential "${c.name}" must be a name like X_BEARER_TOKEN (capitals, digits, underscores), not a value.`,
        path: `${p}.name`,
      });
    }
    if (seenCreds.has(c.name)) errors.push({ code: "credential_invalid", message: `Credential "${c.name}" is declared twice.`, path: p });
    seenCreds.add(c.name);
    for (const h of c.hosts ?? []) {
      if (!m.hosts.includes(h)) {
        errors.push({ code: "credential_host", message: `Credential "${c.name}" names host "${h}", which the package does not declare.`, path: `${p}.hosts` });
      }
    }
    if (c.attach.type === "header" && /^(cookie|host|content-length)$/i.test(c.attach.header)) {
      errors.push({ code: "credential_invalid", message: `Credential "${c.name}" cannot attach to the ${c.attach.header} header.`, path: `${p}.attach` });
    }
    if (c.attach.type === "oauth") {
      for (const key of ["authorizeUrl", "tokenUrl"] as const) {
        try {
          if (new URL(c.attach[key]).protocol !== "https:") throw new Error();
        } catch {
          errors.push({ code: "credential_invalid", message: `Credential "${c.name}" ${key} must be an https URL.`, path: `${p}.attach.${key}` });
        }
      }
      if (c.attach.grant === "client_credentials") {
        for (const key of ["clientIdSecret", "clientSecretSecret"] as const) {
          const v = c.attach[key];
          if (!v || !CREDENTIAL_NAME.test(v)) {
            errors.push({ code: "credential_invalid", message: `Credential "${c.name}" needs ${key}: a secret name like REDDIT_CLIENT_ID.`, path: `${p}.attach.${key}` });
          }
        }
        try {
          const u = new URL(c.attach.tokenUrl);
          if (!matchHost(u, m.hosts)) throw new Error();
        } catch {
          errors.push({ code: "credential_host", message: `Credential "${c.name}" tokenUrl must be on one of the package's hosts.`, path: `${p}.attach.tokenUrl` });
        }
      } else if (c.attach.clientIdSecret !== undefined || c.attach.clientSecretSecret !== undefined) {
        // User sign-in: the host exchanges and refreshes tokens at tokenUrl, so it must be a declared host.
        for (const key of ["clientIdSecret", "clientSecretSecret"] as const) {
          const v = c.attach[key];
          if (v !== undefined && !CREDENTIAL_NAME.test(v)) {
            errors.push({ code: "credential_invalid", message: `Credential "${c.name}" ${key} must be a secret name like GOOGLE_CLIENT_ID.`, path: `${p}.attach.${key}` });
          }
        }
        if (!c.attach.clientIdSecret) errors.push({ code: "credential_invalid", message: `Credential "${c.name}" needs clientIdSecret for user sign-in.`, path: `${p}.attach.clientIdSecret` });
        try {
          if (!matchHost(new URL(c.attach.tokenUrl), m.hosts)) throw new Error();
        } catch {
          errors.push({ code: "credential_host", message: `Credential "${c.name}" tokenUrl must be on one of the package's hosts.`, path: `${p}.attach.tokenUrl` });
        }
      }
    }
  });

  // Files
  let total = 0;
  for (const [path, src] of Object.entries(files)) {
    total += Buffer.byteLength(src, "utf8");
    if (!FILE_PATH.test(path)) {
      errors.push({ code: "file_unexpected", message: `File "${path}" is not allowed. Use tools/<name>.lua, watches/<name>.lua or lib/<name>.lua.`, path });
      continue;
    }
    if (Buffer.byteLength(src, "utf8") > MAX_FILE_BYTES) {
      errors.push({ code: "file_too_large", message: `File "${path}" is over ${MAX_FILE_BYTES / 1024} KB.`, path });
    }
    errors.push(...scanLuaSource(path, src));
  }
  if (total > MAX_PACKAGE_BYTES) {
    errors.push({ code: "file_too_large", message: `Package files total over ${MAX_PACKAGE_BYTES / 1024} KB.` });
  }

  // Tools
  const seenTools = new Set<string>();
  const movesMoney: string[] = [];
  m.tools.forEach((t, i) => {
    if (seenTools.has(t.name)) errors.push({ code: "tool_duplicate", message: `Tool "${t.name}" is declared twice.`, path: `manifest.tools[${i}]` });
    seenTools.add(t.name);
    if (files[`tools/${t.name}.lua`] === undefined) {
      errors.push({ code: "tool_file_missing", message: `Tool "${t.name}" has no tools/${t.name}.lua.`, path: `manifest.tools[${i}]` });
    }
    if (t.movesMoney) {
      movesMoney.push(t.name);
      warnings.push({
        code: "moves_money",
        message: `Tool "${t.name}" moves money or places trades. It will be refused at every autonomy level and cannot be tested.`,
        path: `manifest.tools[${i}]`,
      });
    } else if (MONEY_WORDS.test(t.name) && t.effect !== "read") {
      warnings.push({
        code: "looks_like_money",
        message: `Tool "${t.name}" sounds like it may move money. If it does, set movesMoney.`,
        path: `manifest.tools[${i}]`,
      });
    }
  });
  // Watches: each declared watch needs its file; they poll at most once a minute.
  const seenWatches = new Set<string>();
  m.watches.forEach((w, i) => {
    const p = `manifest.watches[${i}]`;
    if (!WATCH_NAME.test(w.name)) errors.push({ code: "watch_invalid", message: `Watch "${w.name}" needs a name like new_items (lowercase, digits, underscores).`, path: `${p}.name` });
    if (seenWatches.has(w.name)) errors.push({ code: "watch_invalid", message: `Watch "${w.name}" is declared twice.`, path: p });
    seenWatches.add(w.name);
    if (w.intervalSeconds < MIN_WATCH_INTERVAL_SECONDS) {
      errors.push({ code: "watch_invalid", message: `Watch "${w.name}" polls every ${w.intervalSeconds}s. The shortest interval is ${MIN_WATCH_INTERVAL_SECONDS}s.`, path: `${p}.intervalSeconds` });
    }
    if (files[`watches/${w.name}.lua`] === undefined) {
      errors.push({ code: "watch_file_missing", message: `Watch "${w.name}" has no watches/${w.name}.lua.`, path: p });
    }
  });
  for (const path of Object.keys(files)) {
    const wm = /^watches\/(.+)\.lua$/.exec(path);
    if (wm && !seenWatches.has(wm[1]!)) {
      warnings.push({ code: "unused_file", message: `File "${path}" is not a declared watch and will not run.`, path });
    }
    const tm = /^tools\/(.+)\.lua$/.exec(path);
    if (tm && !seenTools.has(tm[1]!)) {
      warnings.push({ code: "unused_file", message: `File "${path}" is not a declared tool and will not run.`, path });
    }
  }

  return { ok: errors.length === 0, manifest: m, errors, warnings, movesMoney };
}

// ---------- Hashing ----------

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = canonical(v);
    }
    return out;
  }
  return value;
}

/** Stable JSON: sorted keys, no undefined. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/**
 * SHA-256 over the package content and reach. Approval binds to this value: change a byte of code, a
 * host, a credential, the rate, a limit or a tool's declared effect and the hash changes.
 * Returns "sha256:<hex>".
 */
export function hashPackage(manifest: ConnectorManifest, files: Record<string, string>): string {
  const body = canonicalJson({
    v: 1,
    manifest: ConnectorManifest.parse(manifest),
    files: Object.keys(files)
      .sort()
      .map((path) => [path, files[path]]),
  });
  return "sha256:" + createHash("sha256").update(body, "utf8").digest("hex");
}

// ---------- Activation plan ----------

export interface ActivationInput {
  id: string;
  manifest: ConnectorManifest;
  files: Record<string, string>;
}

export function describeRateLimit(r: ConnectorManifest["rateLimit"]): string {
  const per = r.perSeconds === 1 ? "second" : r.perSeconds === 60 ? "minute" : r.perSeconds === 3600 ? "hour" : `${r.perSeconds} seconds`;
  return `${r.requests} ${r.requests === 1 ? "request" : "requests"} per ${per}`;
}

function describeAttach(a: ConnectorManifest["credentials"][number]["attach"]): string {
  switch (a.type) {
    case "header":
      return `header ${a.header}`;
    case "bearer":
      return "bearer token";
    case "query":
      return `query parameter ${a.param}`;
    case "basic":
      return "basic auth";
    case "oauth":
      if (a.grant === "client_credentials") return `app-only OAuth from ${a.clientIdSecret} and ${a.clientSecretSecret} (${a.scopes.join(", ") || "no scopes"})`;
      return `OAuth sign-in (${a.scopes.join(", ") || "no scopes"})`;
  }
}

/** What the activation card shows (spec §3.2 step 5), with reach changes against the previous version. */
export function activationPlan(pkg: ActivationInput, previous?: { manifest: ConnectorManifest; files?: Record<string, string> } | null): ActivationPlan {
  const m = pkg.manifest;
  const changes: string[] = [];
  if (previous) {
    const p = previous.manifest;
    for (const h of m.hosts) if (!p.hosts.includes(h)) changes.push(`Adds host ${h}`);
    for (const h of p.hosts) if (!m.hosts.includes(h)) changes.push(`Removes host ${h}`);

    const prevCreds = new Map(p.credentials.map((c) => [c.name, c]));
    const nextCreds = new Map(m.credentials.map((c) => [c.name, c]));
    for (const [name, c] of nextCreds) {
      const old = prevCreds.get(name);
      if (!old) changes.push(`Adds credential ${name} (${describeAttach(c.attach)})`);
      else {
        if (canonicalJson(old.attach) !== canonicalJson(c.attach)) {
          changes.push(`Credential ${name} now attaches as ${describeAttach(c.attach)}, was ${describeAttach(old.attach)}`);
        }
        const oh = old.hosts ?? p.hosts;
        const nh = c.hosts ?? m.hosts;
        for (const h of nh) if (!oh.includes(h)) changes.push(`Credential ${name} now goes to ${h}`);
      }
    }
    for (const name of prevCreds.keys()) if (!nextCreds.has(name)) changes.push(`Removes credential ${name}`);

    if (canonicalJson(p.rateLimit) !== canonicalJson(m.rateLimit)) {
      changes.push(`Rate limit ${describeRateLimit(p.rateLimit)} → ${describeRateLimit(m.rateLimit)}`);
    }
    if (canonicalJson(p.limits) !== canonicalJson(m.limits)) {
      const parts: string[] = [];
      if (p.limits.timeoutMs !== m.limits.timeoutMs) parts.push(`time ${p.limits.timeoutMs / 1000}s → ${m.limits.timeoutMs / 1000}s`);
      if (p.limits.memoryMb !== m.limits.memoryMb) parts.push(`memory ${p.limits.memoryMb} MB → ${m.limits.memoryMb} MB`);
      if (p.limits.maxResponseBytes !== m.limits.maxResponseBytes) parts.push(`response ${p.limits.maxResponseBytes} → ${m.limits.maxResponseBytes} bytes`);
      changes.push(`Limits: ${parts.join(", ")}`);
    }

    const prevTools = new Map(p.tools.map((t) => [t.name, t]));
    const nextTools = new Map(m.tools.map((t) => [t.name, t]));
    for (const [name, t] of nextTools) {
      const old = prevTools.get(name);
      if (!old) {
        changes.push(`Adds tool ${name} (${t.effect}${t.movesMoney ? ", moves money" : ""})`);
        continue;
      }
      if (old.effect !== t.effect) changes.push(`Tool ${name}: effect ${old.effect} → ${t.effect}`);
      if (old.untrusted !== t.untrusted) changes.push(`Tool ${name}: ${t.untrusted ? "now returns third-party text" : "no longer marked as third-party text"}`);
      if (old.movesMoney !== t.movesMoney) changes.push(`Tool ${name}: ${t.movesMoney ? "now moves money" : "no longer moves money"}`);
      if (old.idempotent !== t.idempotent) changes.push(`Tool ${name}: ${t.idempotent ? "now safe to repeat" : "no longer safe to repeat"}`);
      if (canonicalJson(old.input) !== canonicalJson(t.input)) changes.push(`Tool ${name}: inputs changed`);
    }
    for (const name of prevTools.keys()) if (!nextTools.has(name)) changes.push(`Removes tool ${name}`);

    const pw = new Set(p.watches.map((w) => w.name));
    const nw = new Set(m.watches.map((w) => w.name));
    for (const w of nw) if (!pw.has(w)) changes.push(`Adds watch ${w}`);
    for (const w of pw) if (!nw.has(w)) changes.push(`Removes watch ${w}`);

    if (previous.files) {
      const paths = new Set([...Object.keys(previous.files), ...Object.keys(pkg.files)]);
      const changed = [...paths].filter((f) => previous.files![f] !== pkg.files[f]).sort();
      if (changed.length) changes.push(`Code changed: ${changed.join(", ")}`);
    }
  }

  return {
    packageId: pkg.id,
    hash: hashPackage(m, pkg.files),
    hosts: [...m.hosts],
    credentials: m.credentials.map((c) => `${c.name} (${describeAttach(c.attach)}${c.hosts ? `, only to ${c.hosts.join(", ")}` : ""})`),
    rateLimit: describeRateLimit(m.rateLimit),
    tools: m.tools.map((t) => ({ name: t.name, effect: t.effect, untrusted: t.untrusted, movesMoney: t.movesMoney })),
    reachChanges: changes,
  };
}

export { parseHostSpec };
