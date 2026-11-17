// Carries the actor through Inngest (docs/research/accounts-and-orgs.md §1, "Inngest events").
//
// - Every function call and every step runs inside the actor named by its event (`data.actor`), so the
//   services' tenant scoping works in runs exactly as in requests.
// - Every innbot/* event sent without an actor gets the current one, so child runs, delegates, wakes and
//   waits inherit the initiator without each call site remembering to.
//
// Agent runs are often woken by thread forwards whose payload wraps our message in `data.content`, and
// failure handlers see the original under `data.event`; both are searched. Cron runs have no actor:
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

/** The actor an event's data names, looking through forwards and failure wrappers. */
export const actorFromEvent = (event: { name?: string; data?: unknown } | undefined): Actor | null => {
  if (!event) return null;
  const data = event.data as Record<string, unknown> | undefined;
  for (const candidate of [data, parseMaybe(data?.content), (data?.event as { data?: unknown } | undefined)?.data]) {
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
