import { eq } from "drizzle-orm";
import type { Settings } from "@innbot/shared";
import { db, schema } from "../db/client";

export const DEFAULT_SETTINGS: Settings = {
  globalAutonomy: "mostly",
  initiativeDial: 0,
  vacation: false,
  quietHours: { start: "22:00", end: "07:30" },
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  showReasoning: true,
  thinking: "medium",
  dailySpendCapUsd: null,
  defaultModel: "anthropic:claude-sonnet-5-5",
  fastModel: "anthropic:claude-haiku-5-5",
};

export const getSettings = async (): Promise<Settings> => {
  const [row] = await db().select().from(schema.settings).where(eq(schema.settings.id, 1));
  return { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
};

export const updateSettings = async (patch: Partial<Settings>): Promise<Settings> => {
  const next = { ...(await getSettings()), ...patch };
  await db()
    .insert(schema.settings)
    .values({ id: 1, value: next })
    .onConflictDoUpdate({ target: schema.settings.id, set: { value: next } });
  return next;
};
