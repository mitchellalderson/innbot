// Routine slot math (spec §4.2, §4.5): which slot is due, missed runs collapsed into one, quiet hours.
import { CronExpressionParser } from "cron-parser";
import type { Trigger } from "@innbot/shared";

/** ISO minute, e.g. "2026-11-16T08:00:00.000Z". The idempotency key is `${routineId}:${slot}`. */
export const slotOf = (d: Date) => {
  const x = new Date(d);
  x.setUTCSeconds(0, 0);
  return x.toISOString();
};

/**
 * The slot to fire now, or null. Every occurrence in (after, now] collapses into the latest one,
 * so a server that was asleep runs a routine once on wake.
 * @param after the last fired slot (or the routine's creation time).
 */
export const dueSlot = (trigger: Trigger, after: Date, now: Date): string | null => {
  if (trigger.type === "once") {
    const at = new Date(trigger.at);
    if (Number.isNaN(at.getTime())) return null;
    return at <= now && at > after ? slotOf(at) : null;
  }
  if (trigger.type !== "repeating") return null;
  try {
    // prev() is strictly before currentDate, so step one minute past `now` to include its own minute.
    const it = CronExpressionParser.parse(trigger.cron, {
      currentDate: new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 60_000),
      tz: trigger.timezone || "UTC",
    });
    const prev = it.prev().toDate();
    return prev > after && prev <= now ? slotOf(prev) : null;
  } catch {
    return null;
  }
};

/** Next occurrences after `from`. */
export const nextRuns = (trigger: Trigger, from: Date, count = 3): Date[] => {
  if (trigger.type === "once") {
    const at = new Date(trigger.at);
    return at > from ? [at] : [];
  }
  if (trigger.type !== "repeating") return [];
  try {
    const it = CronExpressionParser.parse(trigger.cron, { currentDate: from, tz: trigger.timezone || "UTC" });
    return Array.from({ length: count }, () => it.next().toDate());
  } catch {
    return [];
  }
};

export const isValidCron = (cron: string) => {
  try {
    CronExpressionParser.parse(cron);
    return cron.trim().split(/\s+/).length === 5;
  } catch {
    return false;
  }
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const clock = (h: number, m: number) => {
  const ampm = h < 12 ? "AM" : "PM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ampm}`;
};

/** "Weekdays at 8:00 AM". Falls back to the expression for anything unusual. */
export const scheduleText = (trigger: Trigger): string => {
  // eslint-disable-next-line default-case
  switch (trigger.type) {
    case "once":
      return `Once, ${new Date(trigger.at).toLocaleString("en-US", { timeZone: trigger.timezone || "UTC", dateStyle: "medium", timeStyle: "short" })}`;
    case "events":
      return `On events: ${trigger.watch}`;
    case "webhook":
      return "On webhook";
    case "repeating": {
      const parts = trigger.cron.trim().split(/\s+/);
      if (parts.length !== 5) return trigger.cron;
      const [mi, hr, dom, mon, dow] = parts as [string, string, string, string, string];
      const every = /^\*\/(\d+)$/.exec(mi);
      if (every && hr === "*" && dom === "*" && mon === "*" && dow === "*") return `Every ${every[1]} minutes`;
      if (/^\d+$/.test(mi) && hr === "*" && dom === "*" && mon === "*" && dow === "*") return `Every hour at :${mi.padStart(2, "0")}`;
      if (!/^\d+$/.test(mi) || !/^\d+$/.test(hr) || dom !== "*" || mon !== "*") return trigger.cron;
      const at = clock(Number(hr), Number(mi));
      if (dow === "*") return `Every day at ${at}`;
      if (dow === "1-5" || dow === "MON-FRI") return `Weekdays at ${at}`;
      if (dow === "0,6" || dow === "6,0") return `Weekends at ${at}`;
      if (/^\d$/.test(dow)) return `Every ${DAYS[Number(dow) % 7]} at ${at}`;
      return trigger.cron;
    }
  }
  return "";
};

// ---------- Quiet hours (hold the delivery, not the run) ----------

export const localMinutes = (d: Date, tz: string) => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
};
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export const inQuietHours = (now: Date, tz: string, qh: { start: string; end: string }) => {
  const t = localMinutes(now, tz);
  const s = toMinutes(qh.start);
  const e = toMinutes(qh.end);
  if (s === e) return false;
  return s < e ? t >= s && t < e : t >= s || t < e;
};

/** When the current quiet window ends (assumes inQuietHours is true). */
export const quietEndsAt = (now: Date, tz: string, qh: { start: string; end: string }) => {
  const t = localMinutes(now, tz);
  const e = toMinutes(qh.end);
  const wait = (e - t + 24 * 60) % (24 * 60) || 24 * 60;
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + wait * 60_000);
};

/** The next digest delivery: 08:00 or 18:00 local, whichever comes first. */
export const nextDigestAt = (now: Date, tz: string) => {
  const t = localMinutes(now, tz);
  const targets = [8 * 60, 18 * 60, 32 * 60];
  const target = targets.find((x) => x > t)!;
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + (target - t) * 60_000);
};

export const localDay = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
