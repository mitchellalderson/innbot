// Social platforms. X (search) lives in index.ts with the original seeds; its post tool is added here.
import type { ConnectorManifest } from "@innbot/shared";
import { defaultLimits, limit, readOwn, readUntrusted, write, type SeedEntry } from "./define";

/** Docs: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api */
const linkedin: ConnectorManifest = {
  name: "linkedin",
  title: "LinkedIn pages",
  description:
    "Reads a LinkedIn organisation's posts and share statistics (Community Management API). Paste an access token from the LinkedIn Developer Portal token tool (scopes r_organization_social and rw_organization_admin; it lasts 60 days); sign-in isn't supported yet. Your app needs Community Management API access, and you must be a page admin.",
  hosts: ["api.linkedin.com/rest"],
  credentials: [{ name: "LINKEDIN_ACCESS_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("org_posts", "Recent posts by a LinkedIn organisation: text, state and times.", {
      organization_id: { type: "string", description: "Numeric organisation id, like 2414183" },
      limit: limit(100, 10),
    }, ["organization_id"]),
    readOwn("share_stats", "Organic share statistics for an organisation: impressions, clicks, likes, comments, shares and engagement. Lifetime totals, or daily for a date range.", {
      organization_id: { type: "string" },
      days: { type: "integer", minimum: 1, maximum: 365, description: "Daily figures for the last N days instead of lifetime totals" },
    }, ["organization_id"]),
  ],
  watches: [],
};

/** Docs: https://docs.bsky.app/docs/api/app-bsky-feed-search-posts and app-bsky-feed-get-author-feed */
const bluesky: ConnectorManifest = {
  name: "bluesky",
  title: "Bluesky",
  description:
    "Searches Bluesky posts and reads an account's posts through the public AppView. No sign-in. Read-only for now: posting needs an app-password session exchange, which connectors don't support yet. Unauthenticated search returns the first page only.",
  // api.bsky.app serves search (public.api.bsky.app refuses it); public.api.bsky.app is the cached host for feeds.
  hosts: ["api.bsky.app/xrpc", "public.api.bsky.app/xrpc"],
  credentials: [],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("search_posts", "Search Bluesky posts by keyword. Returns text, author, time, likes, reposts and a link.", {
      query: { type: "string" },
      sort: { type: "string", enum: ["latest", "top"], default: "latest" },
      since: { type: "string", description: "ISO date, like 2026-11-01" },
      limit: limit(100, 25),
    }, ["query"]),
    readUntrusted("author_feed", "Recent posts from one Bluesky account, without replies.", {
      handle: { type: "string", description: "Handle like inngest.com, or a DID" },
      limit: limit(100, 20),
    }, ["handle"]),
  ],
  watches: [],
};

/**
 * Mastodon is a template: each instance is its own host. Use templatePackage("mastodon", host).
 * Docs: https://docs.joinmastodon.org/methods/search/, /methods/timelines/, /methods/statuses/
 */
const mastodon: ConnectorManifest = {
  name: "mastodon",
  title: "Mastodon",
  description:
    "Searches posts, reads hashtag timelines and posts statuses on one Mastodon instance. Template: it ships for mastodon.social; for another instance change the host here and in lib/config.lua, then activate again. Make a token in your instance under Preferences → Development → New application (scopes read and write:statuses). Status search only works on instances with full-text search.",
  hosts: ["mastodon.social"],
  credentials: [{ name: "MASTODON_ACCESS_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("hashtag_timeline", "Recent public posts with a hashtag, as plain text with counts and links.", {
      hashtag: { type: "string", description: "Without the #" },
      limit: limit(40, 20),
    }, ["hashtag"]),
    readUntrusted("search_statuses", "Search posts on this instance by keyword.", {
      query: { type: "string" },
      limit: limit(40, 20),
    }, ["query"]),
    write("post_status", "Post a status from your account. Retrying the same text within an hour does not post twice.", {
      text: { type: "string", maxLength: 500 },
      visibility: { type: "string", enum: ["public", "unlisted", "private"], default: "public" },
    }, ["text"], { idempotent: true }),
  ],
  watches: [],
};

/** Docs: https://developers.google.com/youtube/v3/docs/search/list, channels/list, videos/list */
const youtube: ConnectorManifest = {
  name: "youtube",
  title: "YouTube",
  description:
    "Searches YouTube videos and reads channel and video statistics (YouTube Data API v3, public data only). Needs an API key from Google Cloud with the YouTube Data API enabled. Search has its own small daily quota (about 100 calls).",
  hosts: ["www.googleapis.com/youtube/v3"],
  credentials: [{ name: "YOUTUBE_API_KEY", attach: { type: "query", param: "key" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("search_videos", "Search YouTube videos by keyword, newest or most relevant first.", {
      query: { type: "string" },
      order: { type: "string", enum: ["relevance", "date", "viewCount"], default: "relevance" },
      since_days: { type: "number", description: "Only videos published in the last N days" },
      limit: limit(50, 10),
    }, ["query"]),
    readOwn("channel_stats", "Subscribers, views and video count for a channel, by handle or id.", {
      handle: { type: "string", description: "Like @inngest" },
      channel_id: { type: "string", description: "Like UC..." },
    }),
    readOwn("video_stats", "Views, likes and comments for up to 50 videos.", {
      video_ids: { type: "array", items: { type: "string" }, maxItems: 50 },
    }, ["video_ids"]),
  ],
  watches: [],
};

/**
 * Facebook Pages and Instagram (business accounts linked to a Page) share graph.facebook.com.
 * Docs: https://developers.facebook.com/docs/graph-api/reference/page/feed,
 * https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
 */
const meta: ConnectorManifest = {
  name: "meta",
  title: "Facebook and Instagram",
  description:
    "Reads a Facebook Page's posts and insights, and an Instagram business account's media and media insights (Graph API v27.0). Paste a Page access token from Meta's Graph API Explorer or Business settings (pages_read_engagement, read_insights, instagram_basic, instagram_manage_insights); sign-in isn't supported yet.",
  hosts: ["graph.facebook.com/v27.0"],
  credentials: [{ name: "META_ACCESS_TOKEN", attach: { type: "query", param: "access_token" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("page_posts", "Recent posts on a Facebook Page with links and share counts.", {
      page_id: { type: "string" },
      limit: limit(100, 10),
    }, ["page_id"]),
    readOwn("page_insights", "Daily Page metrics (post engagements, views, follows) for the last N days, up to 90.", {
      page_id: { type: "string" },
      metrics: { type: "array", items: { type: "string" }, description: "Defaults to page_post_engagements, page_views_total, page_follows" },
      days: { type: "integer", minimum: 1, maximum: 90, default: 7 },
    }, ["page_id"]),
    readUntrusted("instagram_media", "Recent posts from an Instagram business account: caption, type, likes, comments and link.", {
      ig_user_id: { type: "string", description: "The Instagram business account id linked to your Page" },
      limit: limit(100, 10),
    }, ["ig_user_id"]),
    readOwn("instagram_media_insights", "Views, reach, likes, comments, saves and shares for one Instagram post.", {
      media_id: { type: "string" },
    }, ["media_id"]),
  ],
  watches: [],
};

/** Docs: https://developers.facebook.com/docs/threads/retrieve-and-discover-posts/retrieve-posts, /docs/threads/insights */
const threads: ConnectorManifest = {
  name: "threads",
  title: "Threads",
  description:
    "Reads your Threads posts and their insights (views, likes, replies, reposts, quotes). Paste a long-lived Threads access token (threads_basic, threads_manage_insights; it lasts 60 days); sign-in isn't supported yet.",
  hosts: ["graph.threads.com/v1.0"],
  credentials: [{ name: "THREADS_ACCESS_TOKEN", attach: { type: "query", param: "access_token" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("my_threads", "Your recent Threads posts with links.", { limit: limit(100, 10) }),
    readOwn("thread_insights", "Views, likes, replies, reposts, quotes and shares for one post.", { media_id: { type: "string" } }, ["media_id"]),
  ],
  watches: [],
};

export const socialSeeds: SeedEntry[] = [
  { manifest: linkedin, examples: [{ tool: "org_posts", input: { organization_id: "2414183", limit: 2 } }] },
  { manifest: bluesky, examples: [{ tool: "search_posts", input: { query: "inngest", limit: 2 } }] },
  { manifest: mastodon, examples: [{ tool: "hashtag_timeline", input: { hashtag: "devtools", limit: 2 } }] },
  { manifest: youtube, examples: [{ tool: "search_videos", input: { query: "durable workflows", limit: 2 } }] },
  { manifest: meta, examples: [{ tool: "page_posts", input: { page_id: "104123456789", limit: 2 } }] },
  { manifest: threads, examples: [{ tool: "my_threads", input: { limit: 2 } }] },
];
