import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { ConnectorManifest } from "@innbot/shared";
import type { Recording } from "../bridge";

export interface SeedPackage {
  manifest: ConnectorManifest;
  files: Record<string, string>;
  /** Recorded calls: replaying them runs every example offline. */
  fixtures: Recording[];
  /** Calls that the fixtures cover, for tests and the connector test UI. */
  examples: { tool: string; input: Record<string, unknown> }[];
  /** Added: first polls that the fixtures cover. */
  watchExamples?: { watch: string; params: Record<string, string> }[];
}

const dirUrl = (name: string) => new URL(`./${name}/`, import.meta.url);

function loadFiles(name: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const sub of ["tools", "lib", "watches"]) {
    const url = new URL(`${sub}/`, dirUrl(name));
    if (!existsSync(url)) continue;
    for (const f of readdirSync(url).sort()) {
      if (f.endsWith(".lua")) files[`${sub}/${f}`] = readFileSync(new URL(f, url), "utf8");
    }
  }
  return files;
}

function loadFixtures(name: string): Recording[] {
  const url = new URL("fixtures.json", dirUrl(name));
  return existsSync(url) ? (JSON.parse(readFileSync(url, "utf8")) as Recording[]) : [];
}

const defaultLimits = { timeoutMs: 20_000, memoryMb: 64, maxResponseBytes: 1_000_000 };

// ---------- Manifests ----------

const hackernews: ConnectorManifest = {
  name: "hackernews",
  title: "Hacker News",
  description: "Search Hacker News stories and read their top comments, through the public Algolia HN API. No sign-in.",
  hosts: ["hn.algolia.com/api/v1"],
  credentials: [],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    {
      name: "search_stories",
      description: "Search Hacker News stories by keyword. Returns title, link, points, comment count and the HN link.",
      effect: "read",
      untrusted: true,
      idempotent: true,
      movesMoney: false,
      input: {
        type: "object",
        properties: {
          query: { type: "string", description: "Keywords" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
          sort: { type: "string", enum: ["relevance", "date"], default: "relevance" },
          since_days: { type: "number", description: "Only stories from the last N days" },
        },
        required: ["query"],
      },
    },
    {
      name: "top_comments",
      description: "Top comments on one Hacker News story, as plain text.",
      effect: "read",
      untrusted: true,
      idempotent: true,
      movesMoney: false,
      input: {
        type: "object",
        properties: {
          story_id: { type: "string", description: "The HN item id" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        },
        required: ["story_id"],
      },
    },
  ],
  watches: [
    {
      name: "new_stories",
      description: "New stories matching a search",
      intervalSeconds: 300,
      label: "new stories matching '{query}'",
      params: {
        type: "object",
        properties: { query: { type: "string", description: "Keywords to match" } },
        required: ["query"],
      },
    },
  ],
};

const reddit: ConnectorManifest = {
  name: "reddit",
  title: "Reddit",
  description:
    "Search Reddit posts and read a subreddit's top posts, through Reddit's API with app-only OAuth. Set REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET from a Reddit app; the server fetches and holds the token.",
  // www.reddit.com/api/v1/access_token is only for the server's token request; tools call oauth.reddit.com.
  hosts: ["oauth.reddit.com", "www.reddit.com/api/v1/access_token"],
  credentials: [
    {
      name: "REDDIT_APP",
      attach: {
        type: "oauth",
        grant: "client_credentials",
        scopes: ["read"],
        authorizeUrl: "https://www.reddit.com/api/v1/authorize",
        tokenUrl: "https://www.reddit.com/api/v1/access_token",
        clientIdSecret: "REDDIT_CLIENT_ID",
        clientSecretSecret: "REDDIT_CLIENT_SECRET",
      },
      hosts: ["oauth.reddit.com"],
    },
  ],
  rateLimit: { requests: 10, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    {
      name: "search_posts",
      description: "Search Reddit posts by keyword, everywhere or in one subreddit.",
      effect: "read",
      untrusted: true,
      idempotent: true,
      movesMoney: false,
      input: {
        type: "object",
        properties: {
          query: { type: "string" },
          subreddit: { type: "string", description: "Optional, like marketing" },
          sort: { type: "string", enum: ["relevance", "hot", "top", "new", "comments"], default: "relevance" },
          time: { type: "string", enum: ["hour", "day", "week", "month", "year", "all"], default: "week" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        },
        required: ["query"],
      },
    },
    {
      name: "subreddit_top",
      description: "Top posts in a subreddit for a time window.",
      effect: "read",
      untrusted: true,
      idempotent: true,
      movesMoney: false,
      input: {
        type: "object",
        properties: {
          subreddit: { type: "string" },
          time: { type: "string", enum: ["hour", "day", "week", "month", "year", "all"], default: "day" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        },
        required: ["subreddit"],
      },
    },
  ],
  watches: [],
};

/**
 * RSS is a template: a connector may only reach hosts it declares, so one feed reader cannot read
 * "any feed". Make a copy per set of feeds with `rssPackage({ hosts })` (or edit the hosts and
 * activate again; the card shows the change).
 */
export function rssManifest(hosts: string[] = ["news.ycombinator.com/rss"], name = "rss"): ConnectorManifest {
  return {
    name,
    title: "RSS feeds",
    description:
      "Reads RSS and Atom feeds. Template: it can only read feeds on the hosts listed below, so add each feed's host (for example blog.example.com/feed) and activate again. It ships with Hacker News' front-page feed.",
    hosts,
    credentials: [],
    rateLimit: { requests: 20, perSeconds: 60 },
    limits: defaultLimits,
    tools: [
      {
        name: "read_feed",
        description: "Read the latest items from an RSS or Atom feed on one of this connector's hosts.",
        effect: "read",
        untrusted: true,
        idempotent: true,
        movesMoney: false,
        input: {
          type: "object",
          properties: {
            url: { type: "string", description: "Feed URL on a declared host" },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
          },
          required: ["url"],
        },
      },
    ],
    watches: [
      {
        name: "new_items",
        description: "New items in a feed",
        intervalSeconds: 900,
        label: "new feed items",
        params: {
          type: "object",
          properties: { url: { type: "string", description: "Feed URL on a declared host" } },
          required: ["url"],
        },
      },
    ],
  };
}

// Package names need two or more characters (shared schema), so "x" is "x-search".
const x: ConnectorManifest = {
  name: "x-search",
  title: "X",
  description: "Search posts from the last 7 days on X (API v2 recent search). Needs an app bearer token.",
  hosts: ["api.x.com/2"],
  credentials: [{ name: "X_BEARER_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 15, perSeconds: 900 },
  limits: defaultLimits,
  tools: [
    {
      name: "search_recent",
      description: "Search recent posts on X. Returns text, author, time and engagement counts.",
      effect: "read",
      untrusted: true,
      idempotent: true,
      movesMoney: false,
      input: {
        type: "object",
        properties: {
          query: { type: "string", description: "X search query, like \"inngest -is:retweet lang:en\"" },
          limit: { type: "integer", minimum: 10, maximum: 100, default: 10 },
        },
        required: ["query"],
      },
    },
  ],
  watches: [],
};

/**
 * Write-effect example for approval demos. Slack incoming-webhook URLs carry their secret in the
 * path, which none of the credential attach types (header, bearer, query, basic, OAuth) can hold
 * without the tool seeing it, so this posts with a bot token to chat.postMessage instead.
 */
const webhookPoster: ConnectorManifest = {
  name: "webhook-poster",
  title: "Slack poster",
  description: "Posts a message to a Slack channel with a bot token. A write: it asks before posting unless you grant it.",
  hosts: ["slack.com/api"],
  credentials: [{ name: "SLACK_BOT_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 1, perSeconds: 1 },
  limits: { ...defaultLimits, timeoutMs: 10_000, maxResponseBytes: 100_000 },
  tools: [
    {
      name: "post_message",
      description: "Post a message to a Slack channel.",
      effect: "write",
      untrusted: false,
      idempotent: false,
      movesMoney: false,
      input: {
        type: "object",
        properties: {
          channel: { type: "string", description: "Channel ID or #name" },
          text: { type: "string", maxLength: 3000 },
        },
        required: ["channel", "text"],
      },
    },
  ],
  watches: [],
};

const EXAMPLES: Record<string, SeedPackage["examples"]> = {
  hackernews: [
    { tool: "search_stories", input: { query: "durable execution", limit: 5 } },
    { tool: "top_comments", input: { story_id: "1", limit: 3 } },
  ],
  reddit: [
    { tool: "search_posts", input: { query: "workflow engine", subreddit: "programming", time: "month", limit: 3 } },
    { tool: "subreddit_top", input: { subreddit: "marketing", time: "week", limit: 3 } },
  ],
  rss: [{ tool: "read_feed", input: { url: "https://news.ycombinator.com/rss", limit: 5 } }],
  "x-search": [{ tool: "search_recent", input: { query: "inngest -is:retweet", limit: 10 } }],
  "webhook-poster": [{ tool: "post_message", input: { channel: "#marketing", text: "Weekly digest is ready." } }],
};

const WATCH_EXAMPLES: Record<string, NonNullable<SeedPackage["watchExamples"]>> = {
  hackernews: [{ watch: "new_stories", params: { query: "inngest" } }],
  rss: [{ watch: "new_items", params: { url: "https://news.ycombinator.com/rss" } }],
};

function build(manifest: ConnectorManifest, dir: string = manifest.name): SeedPackage {
  return { manifest, files: loadFiles(dir), fixtures: loadFixtures(dir), examples: EXAMPLES[manifest.name] ?? [], watchExamples: WATCH_EXAMPLES[manifest.name] ?? [] };
}

/** An RSS connector for your own feed hosts. Fixtures only cover the default feed. */
export function rssPackage(opts: { hosts: string[]; name?: string }): SeedPackage {
  return { ...build(rssManifest(opts.hosts, opts.name ?? "rss"), "rss"), fixtures: [], examples: [], watchExamples: [] };
}

/** The connectors a new install starts with. Each arrives as a draft and needs activation. */
export function seedPackages(): SeedPackage[] {
  return [build(hackernews), build(reddit), build(rssManifest(), "rss"), build(x, "x"), build(webhookPoster)];
}

/** All seed recordings, keyed by package name. */
export function seedFixtures(): Record<string, Recording[]> {
  return Object.fromEntries(seedPackages().map((p) => [p.manifest.name, p.fixtures]));
}
