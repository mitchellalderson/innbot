// Who is calling (docs/research/accounts-and-orgs.md §1). Our own Hono middleware, not @clerk/hono:
//
// 1. AUTH_MODE=none: every request is the implicit local owner (usr_local in ws_local). No sign-in.
// 2. AUTH_MODE=clerk: verify the session token (Authorization: Bearer, or the __session cookie) with
//    @clerk/backend's authenticateRequest. With CLERK_JWT_KEY set that is networkless; without it, the
//    JWKS is fetched once and cached. Then read the v2 claims (sub, o.id, o.rol), map them to our user
//    and workspace (services/accounts.ts, cached), and run the rest of the request as that actor.
//
// The verifier is a parameter so tests use a fake one (no Clerk calls in tests).
import { createClerkClient } from "@clerk/backend";
import type { MiddlewareHandler } from "hono";
import { env } from "../env";
import { LOCAL_ACTOR, withActor, type Actor } from "./tenant";

/** What we need from a verified session token. */
export interface Claims {
  /** Clerk user id. */
  sub: string;
  /** Clerk org id when an org is active; null in the user's personal workspace. */
  orgId: string | null;
  /** Clerk role key, e.g. "org:admin" or "org:member". */
  orgRole: string | null;
  orgSlug: string | null;
}

/** Verifies a request's session. Null when there is none or it is invalid. */
export type Verifier = (req: Request) => Promise<Claims | null>;

/** Maps verified claims to our actor (JIT users, workspaces and memberships). */
export type ResolveActor = (claims: Claims) => Promise<Actor>;

export const clerkVerifier = (): Verifier => {
  const clerk = createClerkClient({ secretKey: env.clerkSecretKey, publishableKey: env.clerkPublishableKey, telemetry: { disabled: true } });
  return async (req) => {
    const state = await clerk.authenticateRequest(req, {
      acceptsToken: "session_token",
      ...(env.clerkJwtKey ? { jwtKey: env.clerkJwtKey } : {}),
      ...(env.clerkAuthorizedParties.length ? { authorizedParties: env.clerkAuthorizedParties } : {}),
    });
    if (!state.isAuthenticated) return null;
    const auth = state.toAuth();
    if (!auth.userId) return null;
    return { sub: auth.userId, orgId: auth.orgId ?? null, orgRole: auth.orgRole ?? null, orgSlug: auth.orgSlug ?? null };
  };
};

export type AuthEnv = { Variables: { actor: Actor } };

/**
 * Sets `c.var.actor` and runs the rest of the request inside that actor's context. `public` paths
 * (health, the Inngest endpoint, inbound webhooks) skip it; they establish their own context.
 */
export const authMiddleware = (opts: {
  mode: "none" | "clerk";
  verify?: Verifier;
  resolve?: ResolveActor;
  isPublic?: (path: string) => boolean;
}): MiddlewareHandler<AuthEnv> => {
  if (opts.mode === "clerk" && (!opts.verify || !opts.resolve)) throw new Error("AUTH_MODE=clerk needs a verifier and a resolver");
  return async (c, next) => {
    if (c.req.method === "OPTIONS" || opts.isPublic?.(c.req.path)) return next();
    let a: Actor;
    if (opts.mode === "none") {
      a = LOCAL_ACTOR;
    } else {
      let claims: Claims | null = null;
      try {
        claims = await opts.verify!(c.req.raw);
      } catch {
        claims = null;
      }
      if (!claims) return c.json({ error: { code: "unauthenticated", message: "Sign in to continue." } }, 401);
      a = await opts.resolve!(claims);
    }
    c.set("actor", a);
    return withActor(a, () => next());
  };
};

/** Clerk role key to ours. Clerk's org creator gets "org:admin". */
export const roleFrom = (orgRole: string | null): Actor["role"] => (orgRole === "org:admin" ? "admin" : "member");

/** Paths that never need a session. */
export const PUBLIC_PATHS = [/^\/api\/health$/, /^\/api\/inngest$/, /^\/api\/hooks\//, /^\/api\/webhooks\/clerk$/, /^\/api\/auth\/config$/, /^\/api\/mcp\/callback$/, /^\/api\/connectors\/oauth\/callback$/];
export const isPublicPath = (p: string) => PUBLIC_PATHS.some((r) => r.test(p));
