// Auto-join: someone who signs up with a verified email at one of CLERK_AUTO_JOIN_DOMAINS becomes a
// member of CLERK_AUTO_JOIN_ORG_ID, with no invitation to accept. Run from the Clerk webhook on
// user.created. Clerk's own "verified domains" only send an invitation; this skips that step.
import { createClerkClient } from "@clerk/backend";
import { env } from "../env";

export interface AutoJoinConfig {
  orgId: string;
  domains: string[];
}

/** Adds a Clerk user to a Clerk org as a member. */
export type JoinOrg = (clerkOrgId: string, clerkUserId: string) => Promise<void>;

type ClerkEmail = { id?: string; email_address?: string; verification?: { status?: string } | null };

/** The org to add this new Clerk user to, or null. Only a verified email at an allowed domain counts. */
export const autoJoinTarget = (user: Record<string, unknown>, cfg: AutoJoinConfig | null): string | null => {
  if (!cfg || !cfg.orgId || !cfg.domains.length) return null;
  const emails = (user.email_addresses as ClerkEmail[] | undefined) ?? [];
  const ok = emails.some((e) => {
    if (e.verification?.status !== "verified") return false;
    const domain = String(e.email_address ?? "").toLowerCase().split("@")[1];
    return !!domain && cfg.domains.includes(domain);
  });
  return ok ? cfg.orgId : null;
};

export const autoJoinConfig = (): AutoJoinConfig | null =>
  env.clerkAutoJoinOrgId && env.clerkAutoJoinDomains.length ? { orgId: env.clerkAutoJoinOrgId, domains: env.clerkAutoJoinDomains } : null;

const isAlreadyMember = (err: unknown) =>
  ((err as { errors?: { code?: string }[] }).errors ?? []).some((e) => e.code === "already_a_member_in_organization");

export const clerkJoiner = (): JoinOrg | null => {
  if (!env.clerkSecretKey) return null;
  const clerk = createClerkClient({ secretKey: env.clerkSecretKey, telemetry: { disabled: true } });
  return async (organizationId, userId) => {
    try {
      await clerk.organizations.createOrganizationMembership({ organizationId, userId, role: "org:member" });
    } catch (err) {
      if (!isAlreadyMember(err)) throw err;
    }
  };
};
