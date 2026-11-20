// set_workspace_context: the Chief of Staff saves what the organisation does, in the owner's words, so
// every agent's prompt starts with it. It changes every agent's instructions, so it asks first; only a
// workspace owner or admin can save it (checked again when it runs).
import { z } from "zod";
import { isAdmin } from "../../db/scope";
import { getWorkspaceContext, setWorkspaceContext, WORKSPACE_CONTEXT_MAX, WorkspaceContextError } from "../../services/workspaceContext";
import { toolError, type ToolSpec } from "./wrap";

const Input = z.object({
  text: z
    .string()
    .max(WORKSPACE_CONTEXT_MAX)
    .describe("What the organisation does and what this workspace is for, in a few plain sentences. The whole note: it replaces the current one."),
});

export const setWorkspaceContextTool: ToolSpec<z.infer<typeof Input>> = {
  name: "set_workspace_context",
  description:
    "Save what the organisation does and what this workspace is for (e.g. 'We work at Inngest. This workspace markets Inngest: positioning, audience research and launches.'). " +
    "Every agent, the team's and everyone's own, reads it at the start of every run. Use the user's own words, keep it short, and include what's already saved that still holds: it replaces the whole note. Only owners and admins can save it.",
  input: Input,
  effect: "write",
  summary: (i) => `Save what the workspace is about (${i.text.trim().length} characters)`,
  gate: async () => {
    const now = await getWorkspaceContext();
    return { reason: `Every agent in the workspace will read this at the start of every run${now ? ", replacing the current note" : ""}.` };
  },
  execute: async (input) => {
    if (!isAdmin()) return toolError("Only a workspace owner or admin can change what the workspace is about. Ask them to set it in Settings → Workspace.");
    try {
      await setWorkspaceContext(input.text, "chief");
    } catch (err) {
      if (err instanceof WorkspaceContextError) return toolError(err.message);
      throw err;
    }
    return { ok: true, note: "Saved. Every agent reads it from its next run." };
  },
};
