// Content, publishing and email: Buffer, Notion, Webflow, Mailchimp.
import type { ConnectorManifest } from "@innbot/shared";
import { defaultLimits, limit, readOwn, readUntrusted, write, type SeedEntry } from "./define";

/** Docs: https://developers.buffer.com/guides/getting-started.md, /guides/posts-and-scheduling.md (GraphQL) */
const buffer: ConnectorManifest = {
  name: "buffer",
  title: "Buffer",
  description:
    "Lists your Buffer channels, schedules posts to them and lists what's scheduled (Buffer's GraphQL API). Make an API key at publish.buffer.com/settings/api. Scheduling is a write: it asks before posting unless granted.",
  hosts: ["api.buffer.com"],
  credentials: [{ name: "BUFFER_API_KEY", attach: { type: "bearer" } }],
  rateLimit: { requests: 10, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readOwn("list_channels", "Connected channels (X, LinkedIn, Instagram and others) with their ids, per organisation.", {}),
    write("create_post", "Queue or schedule a post on one channel. Without a time it goes into the channel's queue.", {
      channel_id: { type: "string" },
      text: { type: "string", maxLength: 5000 },
      due_at: { type: "string", description: "ISO time in UTC, like 2026-12-01T09:00:00Z" },
    }, ["channel_id", "text"]),
    readOwn("scheduled_posts", "Posts waiting to go out, soonest first.", {
      organization_id: { type: "string", description: "Defaults to your first organisation" },
      limit: limit(100, 20),
    }),
  ],
  watches: [],
};

/** Docs: https://developers.notion.com/reference/post-search, /retrieve-a-page, /get-block-children, /patch-block-children */
const notion: ConnectorManifest = {
  name: "notion",
  title: "Notion",
  description:
    "Searches Notion pages, reads a page as text and appends paragraphs to a page. Make an internal integration at notion.so/profile/integrations and share each page or database with it.",
  hosts: ["api.notion.com/v1"],
  credentials: [{ name: "NOTION_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 3, perSeconds: 1 },
  limits: defaultLimits,
  tools: [
    readUntrusted("search", "Find pages shared with the integration by title.", {
      query: { type: "string" },
      limit: limit(100, 10),
    }, ["query"]),
    readUntrusted("read_page", "A page's title and its text, block by block (top level only).", { page_id: { type: "string" } }, ["page_id"]),
    write("append_to_page", "Add paragraphs (or bullets, with lines starting \"- \") to the end of a page.", {
      page_id: { type: "string" },
      text: { type: "string", maxLength: 20000 },
    }, ["page_id", "text"]),
  ],
  watches: [],
};

/** Docs: https://developers.webflow.com/data/v2.0.0/reference/cms/collection-items/staged-items/list-items, /create-item */
const webflow: ConnectorManifest = {
  name: "webflow",
  title: "Webflow",
  description:
    "Lists a Webflow site's CMS collections and items, and creates draft items. Make a site token in Site settings → Apps & integrations with sites:read, CMS:read and CMS:write. New items are staged drafts; publish them in Webflow.",
  hosts: ["api.webflow.com/v2"],
  credentials: [{ name: "WEBFLOW_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("list_items", "Items in a CMS collection, like blog posts, with their fields.", {
      collection_id: { type: "string" },
      limit: limit(100, 20),
    }, ["collection_id"]),
    readOwn("list_collections", "Sites the token can see and their CMS collections.", {}),
    write("create_item", "Create a draft item in a collection. Needs name and slug; other fields by their slugs.", {
      collection_id: { type: "string" },
      fields: { type: "object", description: "Field slug to value; must include name and slug" },
    }, ["collection_id", "fields"]),
  ],
  watches: [],
};

/**
 * Mailchimp is a template: API keys belong to a data centre (the "-us21" end of the key), and the
 * API host is <dc>.api.mailchimp.com. Use templatePackage("mailchimp", "us21.api.mailchimp.com").
 * Docs: https://mailchimp.com/developer/marketing/api/lists/list, /api/campaigns/list, /api/reports/get
 */
const mailchimp: ConnectorManifest = {
  name: "mailchimp",
  title: "Mailchimp",
  description:
    "Reads Mailchimp audiences with their stats, recent campaigns and a campaign's report (opens, clicks, unsubscribes). Template: the host must match your API key's data centre, the part after the dash (for a key ending -us21, use us21.api.mailchimp.com here and in lib/config.lua), then activate again. Make an API key under Profile → Extras → API keys.",
  hosts: ["us1.api.mailchimp.com/3.0"],
  credentials: [{ name: "MAILCHIMP_API_KEY", attach: { type: "bearer" } }],
  rateLimit: { requests: 10, perSeconds: 1 },
  limits: defaultLimits,
  tools: [
    readOwn("list_audiences", "Audiences with member counts and average open and click rates.", { limit: limit(100, 20) }),
    readOwn("recent_campaigns", "Recently sent campaigns with subject, send time and audience.", { limit: limit(100, 10) }),
    readOwn("campaign_report", "Opens, clicks, bounces and unsubscribes for one sent campaign.", { campaign_id: { type: "string" } }, ["campaign_id"]),
  ],
  watches: [],
};

export const contentSeeds: SeedEntry[] = [
  { manifest: buffer, examples: [{ tool: "list_channels", input: {} }] },
  { manifest: notion, examples: [{ tool: "search", input: { query: "launch plan", limit: 2 } }] },
  { manifest: webflow, examples: [{ tool: "list_items", input: { collection_id: "6650c0ffee0000000000b106", limit: 2 } }] },
  { manifest: mailchimp, examples: [{ tool: "list_audiences", input: { limit: 2 } }] },
];
