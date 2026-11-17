// Who is acting, for every request and every Inngest run (docs/research/accounts-and-orgs.md §2).
//
// The actor lives in AsyncLocalStorage. The auth middleware (lib/auth.ts) sets it per request, and the
// Inngest tenant middleware (inngest/tenantMiddleware.ts) sets it per function call and per step, from
// `event.data.actor`. Services read it through `actor()`, `ws()` and `me()`, and db/scope.ts turns it
// into the `org_id` (and owner) predicate every tenant query carries. With no actor, tenant code throws:
// isolation fails closed.
//
// The few places that must look across workspaces (the schedulers, the Clerk webhook, the claim and the
// boot-time re-encrypt) run inside `asSystem()`, which the test-time query guard lets through.
import { AsyncLocalStorage } from "node:async_hooks";
import type { EventActor } from "@innbot/shared";

export type Role = "owner" | "admin" | "member";

export interface Actor {
  /** Our user id (never a Clerk id). */
  userId: string;
  /** Our workspace id: the active org's workspace, or the user's personal one. */
  orgId: string;
  role: Role;
}

/** The implicit owner of a single-user install (AUTH_MODE=none), and of data from before accounts. */
export const LOCAL_USER_ID = "usr_local";
export const LOCAL_WORKSPACE_ID = "ws_local";
export const LOCAL_ACTOR: Actor = Object.freeze({ userId: LOCAL_USER_ID, orgId: LOCAL_WORKSPACE_ID, role: "owner" });

interface Frame {
  actor: Actor | null;
  system: boolean;
}

const store = new AsyncLocalStorage<Frame>();

export class NoActorError extends Error {
  constructor() {
    super("No workspace in context: refusing a tenant query.");
  }
}

/**
 * Runs `fn` in `frame`. A returned thenable is awaited inside the frame too: Drizzle builders are lazy,
 * so `asSystem(() => db().select()…)` would otherwise run its query after the frame had ended.
 */
const enter = <T>(frame: Frame, fn: () => T): T =>
  store.run(frame, () => {
    const out = fn();
    return (out && typeof (out as { then?: unknown }).then === "function" ? store.run(frame, async () => await out) : out) as T;
  });

/** Runs `fn` as `a`. Everything it awaits (queries, publishes, sends) is scoped to that workspace and user. */
export const withActor = <T>(a: Actor, fn: () => T): T => enter({ actor: a, system: false }, fn);

/** Runs `fn` with no actor but allowed to read across workspaces. Use only for schedulers and sync. */
export const asSystem = <T>(fn: () => T): T => enter({ actor: null, system: true }, fn);

let fallback: Actor | null = null;
/** Tests only: the actor used when none is in context. Never set in the server. */
export const setTestActor = (a: Actor | null) => {
  fallback = a;
};

export const maybeActor = (): Actor | null => {
  const f = store.getStore();
  return f ? f.actor : fallback;
};
export const isSystem = (): boolean => store.getStore()?.system === true;

export const actor = (): Actor => {
  const a = maybeActor();
  if (!a) throw new NoActorError();
  return a;
};

/** The current workspace id. */
export const ws = () => actor().orgId;
/** The current user id: the request's user, or the run's initiator. */
export const me = () => actor().userId;

/** The actor as it travels on Inngest events (`event.data.actor`). */
export const eventActor = (a: Actor = actor()): EventActor => ({ orgId: a.orgId, initiatorUserId: a.userId, role: a.role });
export const fromEventActor = (e: EventActor): Actor => ({ orgId: e.orgId, userId: e.initiatorUserId, role: e.role ?? "member" });
