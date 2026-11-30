// Carries the actor through Inngest (docs/research/accounts-and-orgs.md §1, "Inngest events").
//
// - Every function call and every step runs inside the actor named by its event (`data.actor`), so the
//   services' tenant scoping works in runs exactly as in requests.
// - Every innbot/* event sent without an actor gets the current one, so child runs, delegates, wakes and
//   waits inherit the initiator without each call site remembering to.
//
// Agent runs are woken by thread forwards (our message is in `data.events[0]`, or `data.content` in
// older builds), and failure handlers see the original under `data.event`; all are searched. Cron runs have no actor:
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
 * The event that woke a run, as it was sent. Since inngest agents.25 an agent run starts from its
 * thread's forward (`agent/thread.forward`), which carries the original events in `data.events`.
 * Mirrors the SDK's internal `wakingEvent`. Any other event is itself.
 */
export const wakingEvent = <E extends { name?: string; data?: unknown }>(event: E): E => {
  if (event?.name !== "agent/thread.forward") return event;
  const first = (event.data as { events?: E[] } | undefined)?.events?.[0];
  return first ?? event;
};

/** The actor an event's data names, looking through forwards and failure wrappers. */
export const actorFromEvent = (raw: { name?: string; data?: unknown } | undefined): Actor | null => {
  if (!raw) return null;
  const event = wakingEvent(raw);
  const data = event.data as Record<string, unknown> | undefined;
  const failed = data?.event as { name?: string; data?: unknown } | undefined;
  for (const candidate of [data, parseMaybe(data?.content), failed && wakingEvent(failed).data]) {
    const a = EventActor.safeParse((candidate as { actor?: unknown } | null)?.actor);
    if (a.success) return fromEventActor(a.data);
  }
  // Events sent before accounts carried no actor; all of that data belongs to the local owner.
  if (event.name?.startsWith("innbot/") || (data && "conversationId" in data)) return LOCAL_ACTOR;
  return null;
};

const run = <T>(ctx: { event?: unknown }, next: () => Promise<T>): Promise<T> => {
  const a = actorFromEvent(ctx.event as { name?: string; data?: unknown });
  return a ? withActor(a, next) : next();
};

export class TenantMiddleware extends Middleware.BaseMiddleware {
  readonly id = "innbot:tenant";

  override wrapFunctionHandler(args: Middleware.WrapFunctionHandlerArgs) {
    return run(args.ctx as { event?: unknown }, () => args.next());
  }

  override wrapStepHandler(args: Middleware.WrapStepHandlerArgs) {
    return run(args.ctx as { event?: unknown }, () => args.next());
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
