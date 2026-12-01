// Retrying a request through a short outage: a deploy (Render restarts the service), a restart or a
// dropped connection. Only for requests that are safe to repeat, like a send with its clientId.
import { ApiError } from "./api";

/** No answer at all (fetch threw), or a gateway saying the server is down or restarting. */
export const isTransient = (e: unknown) =>
  e instanceof TypeError || (e instanceof ApiError && (e.status === 502 || e.status === 503 || e.status === 504));

/** Tries `fn` until it works, a non-transient error, or `budgetMs` of waiting (1s, 2s, 4s, then 5s apart). */
export async function retryTransient<T>(fn: () => Promise<T>, opts: { budgetMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waited = 0;
  for (let delay = 1000; ; delay = Math.min(delay * 2, 5000)) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransient(e) || waited + delay > (opts.budgetMs ?? 60_000)) throw e;
      await sleep(delay);
      waited += delay;
    }
  }
}
