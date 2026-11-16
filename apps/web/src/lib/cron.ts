// Small cron helper for schedule previews in mock mode and for local presets.
// Supports 5-field cron with *, numbers, lists, ranges and */n steps.

function parseField(f: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const [range, stepS] = part.split("/");
    const step = stepS ? Number(stepS) : 1;
    let lo = min;
    let hi = max;
    if (range && range !== "*") {
      const [a, b] = range.split("-");
      lo = Number(a);
      hi = b != null ? Number(b) : stepS ? max : lo;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function nextRuns(cron: string, count = 3, from = new Date()): Date[] {
  const [m, h, dom, mon, dow] = cron.trim().split(/\s+/);
  if (!m || !h || !dom || !mon || !dow) return [];
  const M = parseField(m, 0, 59);
  const H = parseField(h, 0, 23);
  const D = parseField(dom, 1, 31);
  const Mo = parseField(mon, 1, 12);
  const W = parseField(dow, 0, 6);
  const out: Date[] = [];
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  for (let i = 0; i < 60 * 24 * 40 && out.length < count; i++) {
    if (M.has(d.getMinutes()) && H.has(d.getHours()) && D.has(d.getDate()) && Mo.has(d.getMonth() + 1) && W.has(d.getDay())) {
      out.push(new Date(d));
    }
    d.setMinutes(d.getMinutes() + 1);
  }
  return out;
}

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

export function clock(h: number, m: number) {
  const ap = h >= 12 ? "PM" : "AM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ap}`;
}

export function cronToWords(cron: string): string {
  const [m, h, dom, mon, dow] = cron.trim().split(/\s+/);
  if (!m || !h || !dom || !mon || !dow) return "Custom schedule";
  if (m.startsWith("*/") && h === "*" && dom === "*" && dow === "*") return `Every ${m.slice(2)} minutes`;
  if (m === "0" && h === "*" && dom === "*" && dow === "*") return "Every hour";
  if (/^\d+$/.test(m) && /^\d+$/.test(h)) {
    const t = clock(Number(h), Number(m));
    if (dom === "*" && dow === "*") return `Every day at ${t}`;
    if (dom === "*" && dow === "1-5") return `Weekdays at ${t}`;
    if (dom === "*" && /^\d$/.test(dow)) return `${DAYS[Number(dow)]} at ${t}`;
    if (/^\d+$/.test(dom) && dow === "*") return `Day ${dom} of each month at ${t}`;
  }
  return `Custom: ${cron}`;
}

export function whenWords(d: Date, now = new Date()): string {
  const t = clock(d.getHours(), d.getMinutes());
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((day.getTime() - today.getTime()) / 86400000);
  if (diff === 0) return `Today ${t}`;
  if (diff === 1) return `Tomorrow ${t}`;
  if (diff > 1 && diff < 7) return `${d.toLocaleDateString(undefined, { weekday: "long" })} ${t}`;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${t}`;
}
