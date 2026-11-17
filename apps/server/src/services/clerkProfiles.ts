// Names and avatars from Clerk, fetched once when a user or org is first seen (never per request).
import { createClerkClient } from "@clerk/backend";
import { env } from "../env";
import type { ProfileSource } from "./accounts";

export const clerkProfiles = (): ProfileSource => {
  if (!env.clerkSecretKey) return {};
  const clerk = createClerkClient({ secretKey: env.clerkSecretKey, telemetry: { disabled: true } });
  return {
    user: async (id) => {
      const u = await clerk.users.getUser(id);
      return { email: u.primaryEmailAddress?.emailAddress ?? null, name: u.fullName ?? u.username ?? null, imageUrl: u.imageUrl ?? null };
    },
    org: async (id) => ({ name: (await clerk.organizations.getOrganization({ organizationId: id })).name }),
  };
};
