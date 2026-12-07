/** 12_345 -> "12k", 1_000_000 -> "1M". */
export function tokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

export function dur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function since(iso: string, now = Date.now()): number {
  return now - new Date(iso).getTime();
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function relTime(iso: string, now = Date.now()): string {
  const d = now - new Date(iso).getTime();
  const future = d < 0;
  const a = Math.abs(d);
  const m = Math.round(a / 60000);
  if (m < 1) return future ? "in a moment" : "just now";
  let s: string;
  if (m < 60) s = `${m}m`;
  else if (m < 60 * 24) s = `${Math.round(m / 60)}h`;
  else s = `${Math.round(m / 1440)}d`;
  return future ? `in ${s}` : `${s} ago`;
}

export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", ...(d.getFullYear() !== today.getFullYear() && { year: "numeric" }) });
}

/** The local calendar day of a timestamp, for grouping ("2026-12-07"). */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/**
 * For each item, the day label to show above it: set on the first item of each local day, null
 * otherwise. Items without a time (null) belong to the day before them.
 */
export function dayBreaks(times: (string | null)[]): (string | null)[] {
  let last: string | null = null;
  return times.map((at) => {
    if (!at) return null;
    const k = dayKey(at);
    if (k === last) return null;
    last = k;
    return dayLabel(at);
  });
}

export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Cut at a word boundary; never mid-word, never mid-markup. */
export function preview(text: string, max = 120): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${cut.slice(0, sp > max * 0.6 ? sp : max)}…`;
}

export function expiresIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "Expired";
  const m = Math.round(ms / 60000);
  if (m < 60) return `Expires in ${m}m`;
  return `Expires in ${Math.round(m / 60)}h`;
}

/** Another person's agent reads as theirs ("Alice's Chief of Staff"); your own and the team's by name. */
export const agentLabel = (a: { name: string; ownerName?: string | null; access?: string }) =>
  a.ownerName && a.access !== "owner" ? `${a.ownerName}'s ${a.name}` : a.name;
