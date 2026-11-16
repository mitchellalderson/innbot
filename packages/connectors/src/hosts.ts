// Host specs: "api.example.com" or "api.example.com/v2". Exact hostnames, optional path prefix.

export interface HostSpec {
  host: string;
  /** "" for the whole host, else "/v2" (no trailing slash). */
  pathPrefix: string;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".test", ".invalid", ".example"];

/** Why a host spec is not allowed, or null when it is fine. */
export function hostSpecProblem(spec: string): string | null {
  if (typeof spec !== "string" || spec.length === 0) return "Host is empty";
  if (spec.includes("*")) return `Host "${spec}" uses a wildcard. List exact hosts.`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(spec)) return `Host "${spec}" includes a scheme. Write just the host, like api.example.com.`;
  if (/[?#\s@]/.test(spec)) return `Host "${spec}" has characters that do not belong in a host.`;
  const slash = spec.indexOf("/");
  const host = slash === -1 ? spec : spec.slice(0, slash);
  const path = slash === -1 ? "" : spec.slice(slash);
  if (host !== host.toLowerCase()) return `Host "${spec}" must be lowercase.`;
  if (host.includes(":")) {
    return host.startsWith("[") || host.split(":").length > 2
      ? `Host "${spec}" is an IP address. Use a hostname.`
      : `Host "${spec}" has a port. Only the default HTTPS port is allowed.`;
  }
  if (IPV4.test(host)) return `Host "${spec}" is an IP address. Use a hostname.`;
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s) || host === s.slice(1))) {
    return `Host "${spec}" is a local or reserved name.`;
  }
  const labels = host.split(".");
  if (labels.length < 2) return `Host "${spec}" is a bare name or TLD. List a full hostname.`;
  if (!labels.every((l) => LABEL.test(l))) return `Host "${spec}" is not a valid hostname.`;
  if (/^\d+$/.test(labels[labels.length - 1]!)) return `Host "${spec}" is not a valid hostname.`;
  if (path) {
    if (path === "/") return `Host "${spec}" has an empty path. Drop the trailing slash.`;
    if (path.endsWith("/")) return `Host "${spec}" path must not end with a slash.`;
    if (path.includes("//") || path.split("/").some((seg) => seg === "." || seg === "..")) {
      return `Host "${spec}" has an unsafe path.`;
    }
  }
  return null;
}

export function parseHostSpec(spec: string): HostSpec {
  const slash = spec.indexOf("/");
  return slash === -1 ? { host: spec, pathPrefix: "" } : { host: spec.slice(0, slash), pathPrefix: spec.slice(slash) };
}

/**
 * The declared spec that allows this URL, or null. Exact host match; the path prefix matches on a
 * segment boundary ("/v2" allows "/v2" and "/v2/x", not "/v20"). HTTPS only, default port only.
 */
export function matchHost(url: URL, specs: readonly string[]): string | null {
  if (url.protocol !== "https:") return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  // URL normalises "." and ".." already; reject encoded traversal to be safe.
  const path = url.pathname;
  if (/%2e|%2f|%5c/i.test(path)) return null;
  for (const spec of specs) {
    const s = parseHostSpec(spec);
    if (s.host !== host) continue;
    if (!s.pathPrefix) return spec;
    if (path === s.pathPrefix || path.startsWith(s.pathPrefix + "/")) return spec;
  }
  return null;
}
