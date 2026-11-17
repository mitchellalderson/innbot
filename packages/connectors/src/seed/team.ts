// Team chat and developer communities: Slack, Discord, GitHub, Product Hunt, DEV.
import type { ConnectorManifest } from "@innbot/shared";
import { defaultLimits, limit, readOwn, readUntrusted, write, type SeedEntry } from "./define";

/** Docs: https://docs.slack.dev/reference/methods/conversations.history, chat.postMessage, conversations.list */
const slack: ConnectorManifest = {
  name: "slack",
  title: "Slack",
  description:
    "Lists channels, reads a channel's recent messages and posts messages with a bot token (scopes channels:read, channels:history, chat:write). Invite the bot to each channel it should read. Use an app made for your own workspace: Slack limits history reads for unlisted distributed apps.",
  hosts: ["slack.com/api"],
  credentials: [{ name: "SLACK_BOT_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 20, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("channel_history", "Recent messages in a channel the bot is in, newest first.", {
      channel: { type: "string", description: "Channel ID like C0123ABC" },
      since_hours: { type: "number", description: "Only messages from the last N hours" },
      limit: limit(200, 30),
    }, ["channel"]),
    readOwn("list_channels", "Channels in the workspace with their IDs and member counts.", { limit: limit(200, 100) }),
    write("post_message", "Post a message to a channel, optionally in a thread.", {
      channel: { type: "string", description: "Channel ID or #name" },
      text: { type: "string", maxLength: 3000 },
      thread_ts: { type: "string", description: "Reply in this thread" },
    }, ["channel", "text"]),
  ],
  watches: [],
};

/** Docs: https://docs.discord.com/developers/resources/message */
const discord: ConnectorManifest = {
  name: "discord",
  title: "Discord",
  description:
    "Reads recent messages in a Discord channel and posts messages, as a bot. Make a bot in the Discord developer portal, turn on the Message Content intent so reads include text, and add it to your server with Read Message History and Send Messages.",
  hosts: ["discord.com/api/v10"],
  credentials: [{ name: "DISCORD_BOT_TOKEN", attach: { type: "header", header: "Authorization", prefix: "Bot " } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("read_messages", "Recent messages in a channel, newest first.", {
      channel_id: { type: "string" },
      limit: limit(100, 50),
    }, ["channel_id"]),
    write("send_message", "Post a message to a channel. Mentions are switched off so it cannot ping @everyone.", {
      channel_id: { type: "string" },
      text: { type: "string", maxLength: 2000 },
    }, ["channel_id", "text"]),
  ],
  watches: [],
};

/** Docs: https://docs.github.com/en/rest/repos/repos, /rest/issues/issues, /graphql/guides/using-the-graphql-api-for-discussions */
const github: ConnectorManifest = {
  name: "github",
  title: "GitHub",
  description:
    "Community signals from GitHub: repo stars and forks, weekly star history, open issues and recent discussions. Use a fine-grained token with read access to Metadata, Issues and Discussions (public repos only need Metadata).",
  hosts: ["api.github.com"],
  credentials: [{ name: "GITHUB_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readOwn("repo_stats", "Stars, forks, watchers and open issues for a repo, plus weekly new stars when asked.", {
      repo: { type: "string", description: "owner/name, like inngest/inngest" },
      star_history: { type: "boolean", default: false, description: "Also return new stars per week" },
    }, ["repo"]),
    readUntrusted("list_issues", "Recently updated issues in a repo (pull requests left out).", {
      repo: { type: "string" },
      state: { type: "string", enum: ["open", "closed", "all"], default: "open" },
      since_days: { type: "number" },
      limit: limit(100, 20),
    }, ["repo"]),
    readUntrusted("list_discussions", "Recently updated discussions in a repo, with category, answers and upvotes.", {
      repo: { type: "string" },
      limit: limit(50, 20),
    }, ["repo"]),
  ],
  watches: [],
};

/** Docs: https://api-v2-docs.producthunt.com/query/posts/ */
const producthunt: ConnectorManifest = {
  name: "producthunt",
  title: "Product Hunt",
  description:
    "Top Product Hunt launches by votes for a day or range, and one launch's votes and comments (GraphQL API v2). Use a developer token from your Product Hunt API dashboard. Product Hunt's terms forbid commercial use of the API without their permission.",
  hosts: ["api.producthunt.com/v2/api/graphql"],
  credentials: [{ name: "PRODUCTHUNT_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("top_posts", "Top launches posted in the last N days, by votes.", {
      days: { type: "integer", minimum: 1, maximum: 30, default: 1 },
      topic: { type: "string", description: "Topic slug, like developer-tools" },
      limit: limit(20, 10),
    }),
    readUntrusted("get_post", "One launch by slug: tagline, votes, comments, rank and links.", { slug: { type: "string" } }, ["slug"]),
  ],
  watches: [],
};

/** Docs: https://developers.forem.com/api/v1 */
const devto: ConnectorManifest = {
  name: "devto",
  title: "DEV",
  description:
    "Reads DEV (dev.to) articles by tag or author, and your own articles with views and reactions. Make an API key under Settings → Extensions on dev.to; public reads work without one.",
  hosts: ["dev.to/api"],
  credentials: [{ name: "DEVTO_API_KEY", attach: { type: "header", header: "api-key" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("list_articles", "Recent or top articles with a tag or by a user or organisation.", {
      tag: { type: "string" },
      username: { type: "string" },
      top_days: { type: "integer", minimum: 1, maximum: 365, description: "Most popular from the last N days" },
      limit: limit(100, 10),
    }),
    readOwn("my_articles", "Your published articles with page views, reactions and comments.", { limit: limit(100, 30) }),
  ],
  watches: [],
};

export const teamSeeds: SeedEntry[] = [
  { manifest: slack, examples: [{ tool: "channel_history", input: { channel: "C0MARKETING", limit: 2 } }] },
  { manifest: discord, examples: [{ tool: "read_messages", input: { channel_id: "1200000000000000000", limit: 2 } }] },
  { manifest: github, examples: [{ tool: "repo_stats", input: { repo: "inngest/inngest" } }] },
  { manifest: producthunt, examples: [{ tool: "top_posts", input: { days: 1, limit: 2 } }] },
  { manifest: devto, examples: [{ tool: "list_articles", input: { tag: "inngest", limit: 2 } }] },
];
