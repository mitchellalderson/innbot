// What the organisation does, in the owner's words. One note per workspace that every agent's prompt
// starts with (team agents and everyone's own), so nobody has to repeat it. Admins change it, from
// Settings or by telling the Chief of Staff; members read it. It isn't memory: nothing tidies it.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { inWs, isAdmin, tenant } from "../db/scope";
import { appendLedger } from "../lib/ledger";
import { me } from "../lib/tenant";

export const WORKSPACE_CONTEXT_MAX = 2000;

export class WorkspaceContextError extends Error {}

/** The workspace's note, or null when nobody has written one. */
export const getWorkspaceContext = async () => {
  const t = schema.workspaceContext;
  const [row] = await db().select().from(t).where(inWs(t));
  return row?.text.trim() ? { text: row.text, updatedAt: row.updatedAt.toISOString(), updatedByUserId: row.updatedByUserId } : null;
};

/** Replaces the note (admins only). An empty text clears it. */
export const setWorkspaceContext = async (text: string, actor: "user" | string = "user") => {
  if (!isAdmin()) throw new WorkspaceContextError("Only a workspace owner or admin can change what the workspace is about.");
  const clean = text.trim();
  if (clean.length > WORKSPACE_CONTEXT_MAX) throw new WorkspaceContextError(`Keep it under ${WORKSPACE_CONTEXT_MAX} characters.`);
  const t = schema.workspaceContext;
  if (!clean) await db().delete(t).where(inWs(t));
  else {
    await db()
      .insert(t)
      .values({ ...tenant(), text: clean, updatedByUserId: me(), updatedAt: new Date() })
      .onConflictDoUpdate({ target: t.orgId, set: { text: clean, updatedByUserId: me(), updatedAt: new Date() } });
  }
  await appendLedger({ kind: "workspace", summary: clean ? "Updated what the workspace is about" : "Cleared what the workspace is about", actor, data: { chars: clean.length } });
  return getWorkspaceContext();
};

/** The prompt section, or null. */
export const workspaceContextSection = async () => {
  const c = await getWorkspaceContext();
  return c ? `## About this workspace\nWhat the organisation does and what this workspace is for, from its owner. It applies to everything you do here.\n${c.text}` : null;
};
