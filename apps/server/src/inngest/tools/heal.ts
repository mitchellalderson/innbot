// propose_routine_fix: after the host wakes an agent because its routine keeps failing or comes back
// empty, the agent proposes one specific fix as a card. It changes nothing: the user applies it with
// one click or dismisses it. Only works while the host has a diagnosis open for that routine, so the
// one-per-7-days cap is the host's, not the model's.
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Trigger } from "@innbot/shared";
import { db, schema } from "../../db/client";
import { inWs, mine } from "../../db/scope";
import { truncate } from "../../lib/ids";
import { isValidCron } from "../../lib/schedule";
import { createPost } from "../../services/channels";
import { getSettings } from "../../services/settings";
import { openDiagnosis, proposeFix } from "../../services/selfHeal";
import { toolError, type ToolSpec } from "./wrap";

const Input = z.object({
  routine: z.string().describe("The routine's name or id"),
  diagnosis: z.string().min(1).max(300).describe("One line: what's wrong and why this fixes it"),
  prompt: z.string().min(1).max(4000).optional().describe("The full new prompt, if the prompt should change"),
  cron: z.string().optional().describe("A new 5-field cron schedule in the user's time zone, if the schedule should change"),
  connectors: z.array(z.string()).max(3).optional().describe("Connector names to give the routine's agent, if it lacks one it needs"),
});

export const proposeRoutineFix: ToolSpec<z.infer<typeof Input>> = {
  name: "propose_routine_fix",
  description:
    "Propose one specific fix for a routine that keeps failing or coming back empty: an edited prompt, a new schedule, or a connector to add. Posts a card; nothing changes until the user applies it. Only after the host asks you to diagnose a routine.",
  input: Input,
  effect: "read", // it only posts a card; applying is the user's click
  summary: (i) => `Propose a fix for "${truncate(i.routine, 40)}"`,
  run: async (input, c) => {
    const rows = await db().select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.deleted, false)));
    const ref = input.routine.trim().toLowerCase();
    const r = rows.find((x) => x.id === input.routine) ?? rows.find((x) => x.name.toLowerCase() === ref) ?? null;
    if (!r) return toolError(`No routine "${input.routine}".`);
    if (r.agentId !== c.run.agent.id) return toolError("Only the routine's own agent proposes its fixes.");
    const open = await openDiagnosis(r.id);
    if (!open) return toolError("There's no open diagnosis for this routine. Fixes are proposed only after it keeps failing or coming back empty, at most once a week.");
    if (!input.prompt && !input.cron && !input.connectors?.length) return toolError("Give at least one change: prompt, cron or connectors.");
    let trigger: Trigger | undefined;
    if (input.cron) {
      if (!isValidCron(input.cron)) return toolError(`"${input.cron}" isn't a valid 5-field cron.`);
      trigger = { type: "repeating", cron: input.cron, timezone: (await getSettings()).timezone };
    }
    const addConnectors: string[] = [];
    for (const name of input.connectors ?? []) {
      const [p] = await db().select().from(schema.connectorPackages).where(inWs(schema.connectorPackages, eq(schema.connectorPackages.name, name.trim().toLowerCase())));
      if (!p || p.status !== "active") return toolError(`No active connector "${name}".`);
      addConnectors.push(p.id);
    }
    const post = await createPost({
      channelId: c.run.channel.id,
      kind: "system",
      text: `${c.run.agent.name} proposes a fix for ${r.name}`,
      attachments: [{ type: "routine_fix", fixId: open.id }],
      runId: c.runId,
    });
    const row = await proposeFix(open.id, { diagnosis: input.diagnosis, prompt: input.prompt, trigger, addConnectors }, post.id);
    if (!row) return toolError("That diagnosis is already closed.");
    return { ok: true, note: "The fix is on a card for the user. Nothing changes until they apply it." };
  },
};
