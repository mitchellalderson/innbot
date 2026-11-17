// Who is acting. There are no accounts yet (Clerk users and orgs are planned), so everything belongs
// to one implicit local user. This is the one place to swap for real auth: read the user (and org)
// from the request context then.
import type { Context } from "hono";

export const LOCAL_USER_ID = "local";

/** The signed-in user's id. `c` is unused until auth lands. */
export const currentUserId = (_c?: Context): string => LOCAL_USER_ID;

/** The user's active org, when there are orgs. */
export const currentOrgId = (_c?: Context): string | null => null;
