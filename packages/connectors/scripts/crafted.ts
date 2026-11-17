// Crafted responses for services that need credentials or block unauthenticated clients.
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const now = 1763251200; // 2025-11-16T00:00:00Z
const post = (id: string, sub: string, title: string, score: number, comments: number, selftext = "") => ({
  kind: "t3",
  data: {
    id,
    name: `t3_${id}`,
    subreddit: sub,
    title,
    author: `user_${id}`,
    score,
    num_comments: comments,
    url: `https://www.reddit.com/r/${sub}/comments/${id}/`,
    permalink: `/r/${sub}/comments/${id}/${title.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}/`,
    created_utc: now - Number.parseInt(id, 36) % 86400,
    selftext,
    over_18: false,
  },
});
const listing = (children: unknown[]) => ({ kind: "Listing", data: { after: null, dist: children.length, children, before: null } });

export const crafted: Record<string, (url: string, init: RequestInit) => Response> = {
  reddit(url, init) {
    const auth = new Headers(init.headers).get("authorization");
    if (url === "https://www.reddit.com/api/v1/access_token") {
      const basic = `Basic ${Buffer.from("fake-reddit_client_id-value:fake-reddit_client_secret-value").toString("base64")}`;
      if (auth !== basic) return json({ error: 401, message: "Unauthorized" }, 401);
      return json({ access_token: "fake-reddit-app-token", token_type: "bearer", expires_in: 86400, scope: "*" });
    }
    if (auth !== "Bearer fake-reddit-app-token") return json({ error: 401, message: "Unauthorized" }, 401);
    if (new URL(url).pathname.endsWith("/search")) {
      return json(listing([
        post("1k2a9x", "programming", "Durable workflow engines compared: what we learned after a year", 842, 213, "We moved our background jobs to a durable execution engine. Here is what broke and what got easier."),
        post("1k1z7q", "programming", "Why step functions beat queues for multi-step jobs", 311, 97),
        post("1k0m2c", "programming", "Ask: how do you retry long-running AI agent calls safely?", 128, 64, "Our agents call several APIs per run and partial failures are painful."),
      ]));
    }
    return json(listing([
      post("1jz8aa", "marketing", "What actually worked for developer marketing this year", 1520, 388, "Long thread, but the short version: docs and demos beat ads."),
      post("1jy4bb", "marketing", "Our launch week playbook (template inside)", 977, 142),
      post("1jx1cc", "marketing", "Stop gating your technical content", 640, 201),
    ]));
  },
  x(url, init) {
    const auth = new Headers(init.headers).get("authorization");
    if (auth !== "Bearer fake-x_bearer_token-value") return json({ title: "Unauthorized", status: 401 }, 401);
    return json({
      data: [
        { id: "1989001", text: "Moved our agent pipeline to durable steps and the retries just work now.", author_id: "u1", created_at: "2025-11-15T18:02:11.000Z", lang: "en", public_metrics: { like_count: 214, retweet_count: 31, reply_count: 12, quote_count: 4 } },
        { id: "1989002", text: "Anyone using step.waitForEvent for human approvals? Curious how it scales.", author_id: "u2", created_at: "2025-11-15T15:40:03.000Z", lang: "en", public_metrics: { like_count: 48, retweet_count: 5, reply_count: 9, quote_count: 0 } },
      ],
      includes: { users: [ { id: "u1", username: "buildwithjess", name: "Jess" }, { id: "u2", username: "opsdan", name: "Dan" } ] },
      meta: { newest_id: "1989001", oldest_id: "1989002", result_count: 2 },
    });
  },
  "webhook-poster"(url, init) {
    const auth = new Headers(init.headers).get("authorization");
    if (auth !== "Bearer fake-slack_bot_token-value") return json({ ok: false, error: "invalid_auth" });
    const body = JSON.parse(String(init.body));
    return json({ ok: true, channel: "C0MARKETING", ts: "1763251200.000100", message: { text: body.text, type: "message" } });
  },
};
