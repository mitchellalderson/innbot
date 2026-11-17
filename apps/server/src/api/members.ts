// POST /api/members/:userId/remove: an admin removes someone from the workspace (accounts phase 2).
// In AUTH_MODE=clerk the Clerk membership is deleted first (so their next token no longer carries this
// org), then their things are archived here (services/accounts.ts memberLeftIds). The Clerk webhook does
// the same archiving when someone leaves from Clerk's side; running it twice is harmless.
import { createClerkClient } from "@clerk/backend";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { db, schema } from "../db/client";
import { env } from "../env";
import { actor, asSystem } from "../lib/tenant";
import { memberLeftIds } from "../services/accounts";
import { isMember } from "../services/people";
import { bad, HttpError, notFound } from "./http";

/** Removes a Clerk org membership. Null when Clerk isn't configured. */
export type RemoveFromClerk = (clerkOrgId: string, clerkUserId: string) => Promise<void>;

const clerkRemover = (): RemoveFromClerk | null => {
  if (!env.clerkSecretKey) return null;
  const clerk = createClerkClient({ secretKey: env.clerkSecretKey, telemetry: { disabled: true } });
  return async (organizationId, userId) => {
    await clerk.organizations.deleteOrganizationMembership({ organizationId, userId });
  };
};

export const membersApi = (opts: { authMode?: "none" | "clerk"; removeFromClerk?: RemoveFromClerk | null } = {}) =>
  new Hono().post("/members/:userId/remove", async (c) => {
    const mode = opts.authMode ?? env.authMode;
    if (mode !== "clerk") throw bad("There's only you in local mode.");
    const a = actor();
    if (a.role !== "admin" && a.role !== "owner") throw new HttpError(403, "forbidden", "Only an admin can remove people.");
    const userId = c.req.param("userId");
    if (userId === a.userId) throw bad("You can't remove yourself. Leave the workspace from your account menu.");
    if (!(await isMember(userId))) throw notFound("Member");
    const ids = await asSystem(async () => {
      const [ws] = await db().select().from(schema.workspaces).where(eq(schema.workspaces.id, a.orgId));
      const [user] = await db().select().from(schema.users).where(and(eq(schema.users.id, userId)));
      return { org: ws?.clerkOrgId ?? null, user: user?.clerkUserId ?? null };
    });
    if (!ids.org) throw bad("This is a personal workspace: there's nobody else to remove.");
    const remove = opts.removeFromClerk === undefined ? clerkRemover() : opts.removeFromClerk;
    if (remove && ids.user) {
      try {
        await remove(ids.org, ids.user);
      } catch (err) {
        console.warn("[members] Clerk removal failed:", (err as Error).message);
        return c.json({ error: { code: "clerk_failed", message: "Couldn't remove them in Clerk. Try again." } }, 502);
      }
    }
    const out = await memberLeftIds(a.orgId, userId);
    return c.json({ ok: true, ...out });
  });
