// Carries the actor through Inngest (docs/research/accounts-and-orgs.md §1, "Inngest events").
//
// - Every function call and every step runs inside the actor named by its event (`data.actor`), so the
//   services' tenant scoping works in runs exactly as in requests.
// - Every innbot/* event sent without an actor gets the current one, so child runs, delegates, wakes and
//   waits inherit the initiator without each call site remembering to.
//
// A hand-off's message is in `data.content` and failure handlers see the original under `data.event`;
// both are searched. Agent runs start from a thread's poke, which names no one: see `asSenderOf`. Cron runs have no actor:
// their code reads across workspaces inside asSystem() and acts per row with withActor().
import { Middleware } from "inngest";
import { EventActor } from "@innbot/shared";
import { eventActor, fromEventActor, LOCAL_ACTOR, maybeActor, withActor, type Actor } from "../lib/tenant";

const parseMaybe = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

/**
 * Who each agent run in this request acts for, by Inngest run id. An agent run starts from a poke that
 * names only its thread, so middleware can't read the sender from the event. The handler records it
 * (see `asSenderOf`), and every step the run executes in the same request looks it up here.
 */
const senders = new Map<string, Actor>();

/**
 * Runs `fn` as the sender of an agent run's message. The SDK hands our functions (model, system,
 * tools, the handler) the message itself. Pass the run id from the handler so its steps act for the
 * same person.
 */
export const asSenderOf = <T>(event: unknown, fn: () => T, runId?: string): T => {
  const a = actorFromEvent(event as { name?: string; data?: unknown });
  if (!a) return fn();
  if (runId) senders.set(runId, a);
  return withActor(a, fn);
};

/** The actor an event's data names, looking through hand-offs and failure wrappers. */
export const actorFromEvent = (raw: { name?: string; data?: unknown } | undefined): Actor | null => {
  if (!raw) return null;
  const event = raw;
  const data = event.data as Record<string, unknown> | undefined;
  const failed = data?.event as { name?: string; data?: unknown } | undefined;
  for (const candidate of [data, parseMaybe(data?.content), failed?.data]) {
    const a = EventActor.safeParse((candidate as { actor?: unknown } | null)?.actor);
    if (a.success) return fromEventActor(a.data);
  }
  // Events sent before accounts carried no actor; all of that data belongs to the local owner.
  if (event.name?.startsWith("innbot/") || (data && "conversationId" in data)) return LOCAL_ACTOR;
  return null;
};

const run = <T>(ctx: { event?: unknown; runId?: string }, next: () => Promise<T>): Promise<T> => {
  const a = actorFromEvent(ctx.event as { name?: string; data?: unknown }) ?? (ctx.runId ? senders.get(ctx.runId) : undefined);
  return a ? withActor(a, next) : next();
};

export class TenantMiddleware extends Middleware.BaseMiddleware {
  readonly id = "innbot:tenant";

  override async wrapRequest(args: Middleware.WrapRequestArgs) {
    try {
      return await args.next();
    } finally {
      senders.delete(args.runId);
    }
  }

  override wrapFunctionHandler(args: Middleware.WrapFunctionHandlerArgs) {
    return run(args.ctx as { event?: unknown; runId?: string }, () => args.next());
  }

  override wrapStepHandler(args: Middleware.WrapStepHandlerArgs) {
    return run(args.ctx as { event?: unknown; runId?: string }, () => args.next());
  }

  override transformSendEvent(arg: Middleware.TransformSendEventArgs) {
    const a = maybeActor();
    if (!a) return arg;
    return {
      ...arg,
      events: arg.events.map((e) =>
        e.name?.startsWith("innbot/") && e.data && typeof e.data === "object" && !("actor" in e.data)
          ? { ...e, data: { ...e.data, actor: eventActor(a) } }
          : e,
      ),
    };
  }
}
