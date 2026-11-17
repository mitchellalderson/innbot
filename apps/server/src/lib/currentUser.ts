// Who is acting, for code that used to assume one local user. The actor comes from the request (auth
// middleware) or the run (Inngest tenant middleware); see lib/tenant.ts.
import { me, ws } from "./tenant";

/** The signed-in user's id (our id, never Clerk's). */
export const currentUserId = (): string => me();

/** The active workspace id. */
export const currentOrgId = (): string => ws();
