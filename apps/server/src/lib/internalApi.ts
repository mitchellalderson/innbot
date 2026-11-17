// Calls our own REST routes in-process, so tools that manage agents, channels and routines go
// through exactly the validation the app uses (slug rules, delete impact, routine reassignment).
// Routes only: no Inngest handler. Loaded lazily by tools to avoid an import cycle.
import { Hono } from "hono";
import { agentsApi } from "../api/agents";
import { channelsApi } from "../api/channels";
import { HttpError } from "../api/http";
import { routinesApi } from "../api/routines";

let app: Hono | null = null;

const build = () => {
  const a = new Hono();
  a.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: { code: err.code, message: err.message } }, err.status);
    return c.json({ error: { code: "internal", message: (err as Error).message || "Something went wrong." } }, 500);
  });
  a.route("/api", agentsApi);
  a.route("/api", channelsApi);
  a.route("/api", routinesApi);
  return a;
};

export const internalApi = async <T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> => {
  app ??= build();
  const res = await app.request(`/api${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? `That didn't work (${res.status}).`), { status: res.status });
  return json as T;
};
