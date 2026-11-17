// Settings are per user per workspace: autonomy ceiling, quiet hours, spend cap and default models
// follow the person a run acts for.
import type { Settings } from "@innbot/shared";
import { db, schema } from "../db/client";
import { mine } from "../db/scope";
import { me, ws } from "../lib/tenant";

export const DEFAULT_SETTINGS: Settings = {
  globalAutonomy: "mostly",
  initiativeDial: 0,
  vacation: false,
  quietHours: { start: "22:00", end: "07:30" },
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  showReasoning: true,
  thinking: "high",
  dailySpendCapUsd: null,
  defaultModel: "anthropic:claude-sonnet-5-5",
  fastModel: "anthropic:claude-haiku-5-5",
  decisionModel: "openrouter:liquid/d1.2-ultra",
  sessionIdleHours: 6,
  memoryTidy: true,
  docRefresh: true,
  suggestRoutines: true,
  awayBrief: true,
  topicShiftHints: true,
};

const t = schema.settings;

export const getSettings = async (): Promise<Settings> => {
  const [row] = await db().select().from(t).where(mine(t));
  return { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
};

export const updateSettings = async (patch: Partial<Settings>): Promise<Settings> => {
  const next = { ...(await getSettings()), ...patch };
  await db()
    .insert(t)
    .values({ orgId: ws(), userId: me(), value: next })
    .onConflictDoUpdate({ target: [t.orgId, t.userId], set: { value: next } });
  return next;
};
