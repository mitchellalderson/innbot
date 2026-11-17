// "Let agents decide" (§2.3): one fast routing call picks up to 3 members whose jobs fit.
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db/client";
import { usable } from "../db/scope";
import { oneShot } from "../inngest/models";
import { configAt } from "./agents";

export const routeWithModel = async (text: string, memberIds: string[]): Promise<string[] | null> => {
  if (memberIds.length === 0) return null;
  const rows = await db().select().from(schema.agents).where(usable(schema.agents, inArray(schema.agents.id, memberIds)));
  const roster = await Promise.all(
    rows
      .filter((r) => !r.archived && !r.deleted)
      .map(async (r) => {
        const cfg = await configAt(r.id, r.configVersion);
        return `- ${r.slug}: ${r.description ?? ""} ${cfg?.role ?? ""}`.trim();
      }),
  );
  const out = await oneShot({
    system:
      "You route a message in a team channel to the agents whose jobs fit it best. Pick 1 to 3 slugs from the roster. Pick fewer when fewer fit.",
    prompt: `Roster:\n${roster.join("\n")}\n\nMessage:\n${text.slice(0, 4000)}`,
    output: z.object({ slugs: z.array(z.string()).max(3) }),
  });
  const ids = out.slugs.map((s) => rows.find((r) => r.slug === s.replace(/^@/, ""))?.id).filter((x): x is string => !!x);
  return ids.length ? ids : null;
};
