// GET /api/live/token: a short-lived Inngest Realtime subscription token for the browser.
// The channel is always this server's workspace channel; the browser can't name another. It may ask
// for a subset of topics with ?topics=a,b; anything outside LIVE_TOPICS is refused.
import { Hono } from "hono";
import { getSubscriptionToken } from "inngest/realtime";
import { env, SERVER_VERSION } from "../env";
import { inngest } from "../inngest/client";
import { LIVE_TOPICS, liveChannel, type LiveTopic } from "../lib/realtime";

export interface LiveToken {
  key: string;
  apiBaseUrl: string | null;
  channel: string;
  topics: LiveTopic[];
  serverVersion: string;
}

export type IssueToken = (channel: string, topics: LiveTopic[]) => Promise<{ key: string; apiBaseUrl: string | null }>;

const issueRealtimeToken: IssueToken = async (channel, topics) => {
  const t = await getSubscriptionToken(inngest, { channel, topics });
  if (!t.key) throw new Error("No realtime token returned");
  return { key: t.key, apiBaseUrl: env.realtimePublicUrl || t.apiBaseUrl || null };
};

export const liveApi = (issue: IssueToken = issueRealtimeToken, channel = () => liveChannel(env.workspaceId).name) =>
  new Hono().get("/live/token", async (c) => {
    const asked = c.req.query("topics");
    const topics = asked ? asked.split(",").map((t) => t.trim()).filter(Boolean) : [...LIVE_TOPICS];
    const unknown = topics.filter((t) => !(LIVE_TOPICS as readonly string[]).includes(t));
    if (unknown.length || !topics.length) {
      return c.json({ error: { code: "bad_topics", message: `Unknown topics: ${unknown.join(", ") || "(none)"}` } }, 400);
    }
    const ch = channel();
    const scoped = [...new Set(topics)] as LiveTopic[];
    let issued: Awaited<ReturnType<IssueToken>>;
    try {
      issued = await issue(ch, scoped);
    } catch (err) {
      console.warn("[live] token failed:", (err as Error).message);
      return c.json({ error: { code: "live_unavailable", message: "Live updates are unavailable right now." } }, 503);
    }
    c.header("cache-control", "no-store");
    return c.json({ ...issued, channel: ch, topics: scoped, serverVersion: SERVER_VERSION } satisfies LiveToken);
  });
