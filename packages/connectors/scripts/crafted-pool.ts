// Hand-written responses for the marketing connector pool, in the shapes the providers' docs show.
// No real API is called: record-seeds.ts captures them through the real bridge so request keys match.
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

type Handler = (url: string, init: RequestInit) => Response;

/** Answers only when the host attached the fake credential the recorder hands out. */
const needs = (check: (url: URL, h: Headers) => boolean, body: unknown): Handler => (url, init) => {
  const ok = check(new URL(url), new Headers(init.headers));
  return ok ? json(body) : json({ error: "unauthorized" }, 401);
};
const bearer = (name: string) => (_: URL, h: Headers) => h.get("authorization") === `Bearer fake-${name.toLowerCase()}-value`;
const query = (param: string, name: string) => (u: URL) => u.searchParams.get(param) === `fake-${name.toLowerCase()}-value`;
const header = (header: string, value: string) => (_: URL, h: Headers) => h.get(header) === value;
const none = () => true;

export const craftedPool: Record<string, Handler> = {
  // ---------- Social ----------
  linkedin: needs(bearer("LINKEDIN_ACCESS_TOKEN"), {
    paging: { start: 0, count: 2, links: [] },
    elements: [
      { id: "urn:li:share:7393000000000000001", author: "urn:li:organization:2414183", commentary: "Durable execution for AI agents: what we shipped this quarter.", visibility: "PUBLIC", lifecycleState: "PUBLISHED", createdAt: 1763049600000, publishedAt: 1763049600000, lastModifiedAt: 1763049605000, distribution: { feedDistribution: "MAIN_FEED" } },
      { id: "urn:li:share:7392000000000000002", author: "urn:li:organization:2414183", commentary: "We're hiring developer advocates.", visibility: "PUBLIC", lifecycleState: "PUBLISHED", createdAt: 1762790400000, publishedAt: 1762790400000, lastModifiedAt: 1762790400000 },
    ],
  }),
  bluesky: needs(none, {
    posts: [
      { uri: "at://did:plc:abc123/app.bsky.feed.post/3m5hjnkz7ty2g", cid: "bafyreia1", author: { did: "did:plc:abc123", handle: "jess.dev", displayName: "Jess" }, record: { $type: "app.bsky.feed.post", text: "Inngest's step.waitForEvent made our approval flow tiny.", createdAt: "2025-11-15T18:00:14Z" }, replyCount: 2, repostCount: 4, likeCount: 31, quoteCount: 0, indexedAt: "2025-11-15T18:00:15.747Z" },
      { uri: "at://did:plc:def456/app.bsky.feed.post/3m5gq2abcde2x", cid: "bafyreia2", author: { did: "did:plc:def456", handle: "opsdan.bsky.social", displayName: "Dan" }, record: { $type: "app.bsky.feed.post", text: "Comparing inngest and queues for fan-out jobs, notes soon.", createdAt: "2025-11-15T09:12:00Z" }, replyCount: 0, repostCount: 1, likeCount: 7, quoteCount: 0, indexedAt: "2025-11-15T09:12:01.000Z" },
    ],
    cursor: "MjU",
    hitsTotal: 120,
  }),
  mastodon: needs(bearer("MASTODON_ACCESS_TOKEN"), [
    { id: "115500000000000001", created_at: "2025-11-15T18:01:50.000Z", url: "https://mastodon.social/@devrel/115500000000000001", visibility: "public", language: "en", content: "<p>New post on durable functions for <a href=\"https://mastodon.social/tags/devtools\">#devtools</a> folks &amp; friends</p>", replies_count: 1, reblogs_count: 3, favourites_count: 12, account: { id: "1", username: "devrel", acct: "devrel", display_name: "Dev Rel" } },
    { id: "115500000000000002", created_at: "2025-11-15T16:20:00.000Z", url: "https://fosstodon.org/@builder/115499", visibility: "public", language: "en", content: "<p>What's your favourite <a href=\"https://mastodon.social/tags/devtools\">#devtools</a> launch this month?</p>", replies_count: 8, reblogs_count: 0, favourites_count: 4, account: { id: "2", username: "builder", acct: "builder@fosstodon.org", display_name: "Builder" } },
  ]),
  youtube: needs(query("key", "YOUTUBE_API_KEY"), {
    kind: "youtube#searchListResponse",
    nextPageToken: "CAIQAA",
    regionCode: "US",
    pageInfo: { totalResults: 1000000, resultsPerPage: 2 },
    items: [
      { kind: "youtube#searchResult", id: { kind: "youtube#video", videoId: "a1B2c3D4e5F" }, snippet: { publishedAt: "2025-11-10T15:00:00Z", channelId: "UCabc123", title: "Durable workflows in 10 minutes", description: "Build a retrying, resumable pipeline.", channelTitle: "Inngest" } },
      { kind: "youtube#searchResult", id: { kind: "youtube#video", videoId: "Z9y8X7w6V5u" }, snippet: { publishedAt: "2025-11-02T12:00:00Z", channelId: "UCdef456", title: "Why your background jobs need durability", description: "A talk on failure modes.", channelTitle: "Backend Weekly" } },
    ],
  }),
  meta: needs(query("access_token", "META_ACCESS_TOKEN"), {
    data: [
      { id: "104123456789_9001", message: "Our launch week recap is live.", created_time: "2025-11-14T15:00:00+0000", permalink_url: "https://www.facebook.com/104123456789/posts/9001", shares: { count: 12 } },
      { id: "104123456789_9000", message: "Join our workshop on durable AI agents.", created_time: "2025-11-10T17:30:00+0000", permalink_url: "https://www.facebook.com/104123456789/posts/9000" },
    ],
    paging: { cursors: { before: "QVFIUm1", after: "QVFIUm2" } },
  }),
  threads: needs(query("access_token", "THREADS_ACCESS_TOKEN"), {
    data: [
      { id: "18050000000000001", media_product_type: "THREADS", media_type: "TEXT_POST", text: "Shipped: realtime streaming for agent runs.", permalink: "https://www.threads.com/@inngest/post/DAbc1", timestamp: "2025-11-14T15:00:00+0000", is_quote_post: false },
      { id: "18050000000000002", media_product_type: "THREADS", media_type: "IMAGE", text: "Office hours today at 10am PT.", permalink: "https://www.threads.com/@inngest/post/DAbc2", timestamp: "2025-11-12T16:00:00+0000", is_quote_post: false },
    ],
    paging: { cursors: { before: "BEFORE", after: "AFTER" } },
  }),

  // ---------- Team and community ----------
  slack: needs(bearer("SLACK_BOT_TOKEN"), {
    ok: true,
    messages: [
      { type: "message", user: "U0ANA", text: "Launch post is up, please share!", ts: "1763229600.000200", reply_count: 3, thread_ts: "1763229600.000200" },
      { type: "message", user: "U0DAN", text: "Webinar signups passed 400.", ts: "1763215200.000100" },
    ],
    has_more: true,
    response_metadata: { next_cursor: "bmV4dF90czoxNTEyMDg1ODYxMDAwNTQz" },
  }),
  discord: needs(header("authorization", "Bot fake-discord_bot_token-value"), [
    { id: "1300000000000000002", channel_id: "1200000000000000000", author: { id: "99", username: "mira" }, content: "Is there a guide for running agents on step.ai?", timestamp: "2025-11-15T09:00:00.000000+00:00", edited_timestamp: null },
    { id: "1300000000000000001", channel_id: "1200000000000000000", author: { id: "98", username: "theo" }, content: "Loving the new realtime streams.", timestamp: "2025-11-15T08:59:00.000000+00:00", edited_timestamp: null },
  ]),
  github: needs(bearer("GITHUB_TOKEN"), {
    id: 371112285, full_name: "inngest/inngest", description: "A workflow orchestration platform.", html_url: "https://github.com/inngest/inngest",
    stargazers_count: 4812, forks_count: 241, subscribers_count: 38, open_issues_count: 117, pushed_at: "2025-11-15T21:10:00Z",
  }),
  producthunt: needs(bearer("PRODUCTHUNT_TOKEN"), {
    data: { posts: { edges: [
      { node: { id: "1001", name: "Agent Kit", slug: "agent-kit", tagline: "Build durable AI agents", url: "https://www.producthunt.com/posts/agent-kit", website: "https://www.producthunt.com/r/abc", votesCount: 512, commentsCount: 48, createdAt: "2025-11-15T08:01:00Z", dailyRank: 1 } },
      { node: { id: "1002", name: "Launch Notes", slug: "launch-notes", tagline: "Changelogs people read", url: "https://www.producthunt.com/posts/launch-notes", website: "https://www.producthunt.com/r/def", votesCount: 301, commentsCount: 22, createdAt: "2025-11-15T08:01:00Z", dailyRank: 2 } },
    ] } },
  }),
  devto: needs(none, [
    { type_of: "article", id: 3018315, title: "Asynchronous jobs made easy with Inngest", description: "Queues without the queue.", url: "https://dev.to/ishan/asynchronous-jobs-made-easy-with-inngest-2c1a", comments_count: 4, public_reactions_count: 37, published_timestamp: "2025-11-12T18:01:50Z", tag_list: ["inngest", "typescript"], user: { username: "ishan" } },
    { type_of: "article", id: 3011200, title: "Durable functions in Next.js", description: "Steps, retries and sleeps.", url: "https://dev.to/marta/durable-functions-in-nextjs-4k2b", comments_count: 1, public_reactions_count: 12, published_timestamp: "2025-11-09T10:00:00Z", tag_list: ["inngest", "nextjs"], user: { username: "marta" } },
  ]),

  // ---------- CRM ----------
  attio: needs(bearer("ATTIO_API_KEY"), {
    data: [
      { id: { workspace_id: "14beef7a-0000-4000-8000-000000000001", object_id: "97052eb9-0000-4000-8000-000000000002", record_id: "bf071e1f-0000-4000-8000-000000000003" }, record_text: "Acme", record_image: null, object_slug: "companies", domains: ["acme.com"] },
      { id: { workspace_id: "14beef7a-0000-4000-8000-000000000001", object_id: "97052eb9-0000-4000-8000-000000000004", record_id: "bf071e1f-0000-4000-8000-000000000005" }, record_text: "Ada Lovelace", record_image: null, object_slug: "people", email_addresses: ["ada@acme.com"], phone_numbers: [] },
    ],
  }),
  hubspot: needs(bearer("HUBSPOT_ACCESS_TOKEN"), {
    total: 2,
    results: [
      { id: "100451", properties: { createdate: "2024-01-17T19:55:04.281Z", email: "ada@acme.com", firstname: "Ada", lastname: "Lovelace", company: "Acme", jobtitle: "CTO", lifecyclestage: "opportunity", hs_object_id: "100451" }, createdAt: "2024-01-17T19:55:04.281Z", updatedAt: "2025-11-11T13:27:39.356Z", archived: false },
      { id: "100452", properties: { createdate: "2024-03-02T10:00:00.000Z", email: "adam@globex.io", firstname: "Adam", lastname: "Ng", company: "Globex", jobtitle: "Head of Platform", lifecyclestage: "lead", hs_object_id: "100452" }, createdAt: "2024-03-02T10:00:00.000Z", updatedAt: "2025-10-30T09:00:00.000Z", archived: false },
    ],
  }),
  clay: needs(header("clay-api-key", "fake-clay_api_key-value"), {
    data: [
      { company_name: { status: "success", value: "Acme", fields: null }, domain: { status: "success", value: "acme.com", fields: null } },
      { company_name: { status: "success", value: "Globex", fields: null }, domain: { status: "success", value: "globex.io", fields: null } },
    ],
    cursor: "c_2",
  }),

  // ---------- Analytics and data ----------
  hex: needs(bearer("HEX_API_TOKEN"), {
    values: [
      { id: "5a8f1c2e-0000-4000-8000-000000000001", title: "Weekly pipeline", description: "Signups to paid by channel", type: "PROJECT", lastEditedAt: "2025-11-14T16:00:00Z", lastPublishedAt: "2025-11-14T16:05:00Z", owner: { email: "data@example.com" }, status: { name: "Published" } },
      { id: "5a8f1c2e-0000-4000-8000-000000000002", title: "Launch dashboard", description: null, type: "PROJECT", lastEditedAt: "2025-11-10T12:00:00Z", lastPublishedAt: null, owner: { email: "growth@example.com" }, status: { name: "In development" } },
    ],
    pagination: { after: "abc", before: null },
  }),
  "google-analytics": needs(bearer("GOOGLE_ANALYTICS_ACCESS_TOKEN"), {
    dimensionHeaders: [{ name: "date" }],
    metricHeaders: [{ name: "activeUsers", type: "TYPE_INTEGER" }, { name: "sessions", type: "TYPE_INTEGER" }],
    rows: [
      { dimensionValues: [{ value: "20251115" }], metricValues: [{ value: "412" }, { value: "530" }] },
      { dimensionValues: [{ value: "20251114" }], metricValues: [{ value: "388" }, { value: "497" }] },
    ],
    rowCount: 28,
    metadata: { currencyCode: "USD", timeZone: "America/Los_Angeles" },
    kind: "analyticsData#runReport",
  }),
  "search-console": needs(bearer("SEARCH_CONSOLE_ACCESS_TOKEN"), {
    rows: [
      { keys: ["inngest"], clicks: 1200, impressions: 4500, ctr: 0.2667, position: 1.1 },
      { keys: ["durable functions"], clicks: 40, impressions: 2100, ctr: 0.019, position: 8.4 },
    ],
    responseAggregationType: "byProperty",
  }),
  ahrefs: (url, init) => {
    if (new Headers(init.headers).get("authorization") !== "Bearer fake-ahrefs_api_key-value") return json({ error: "unauthorized" }, 401);
    return new URL(url).pathname.endsWith("/domain-rating")
      ? json({ domain_rating: { domain_rating: 91.0, ahrefs_rank: 2 } })
      : json({ metrics: { live: 1234567, all_time: 9876543, live_refdomains: 54321, all_time_refdomains: 123456 } });
  },
  airtable: needs(bearer("AIRTABLE_TOKEN"), {
    records: [
      { id: "rec560UJdUtocSouk", createdTime: "2025-11-01T21:03:48.000Z", fields: { Name: "Launch week recap", Status: "Published", Channel: "Blog" } },
      { id: "rec3lbPRG4aVqkeOQ", createdTime: "2025-11-03T09:12:00.000Z", fields: { Name: "Agent patterns guide", Status: "Draft", Channel: "Docs" } },
    ],
    offset: "itrZXXXXXXXX/rec3lbPRG4aVqkeOQ",
  }),

  // ---------- Content and publishing ----------
  buffer: (url, init) => {
    if (new Headers(init.headers).get("authorization") !== "Bearer fake-buffer_api_key-value") return json({ errors: [{ message: "Unauthorized" }] }, 401);
    const q = String(JSON.parse(String(init.body)).query);
    if (q.includes("organizations")) return json({ data: { account: { organizations: [{ id: "org_6650a1", name: "Inngest" }] } } });
    return json({ data: { channels: [
      { id: "ch_6650b1", name: "inngest", displayName: "Inngest", service: "linkedin", isQueuePaused: false },
      { id: "ch_6650b2", name: "inngest", displayName: "@inngest", service: "twitter", isQueuePaused: false },
    ] } });
  },
  notion: needs(bearer("NOTION_TOKEN"), {
    object: "list",
    results: [
      { object: "page", id: "59833787-2cf9-4fdf-8782-e53db20768a5", url: "https://www.notion.so/Launch-plan-598337872cf94fdf8782e53db20768a5", last_edited_time: "2025-11-14T10:00:00.000Z", in_trash: false, properties: { title: { id: "title", type: "title", title: [{ type: "text", plain_text: "Launch plan" }] } } },
      { object: "page", id: "a1b2c3d4-0000-4000-8000-000000000002", url: "https://www.notion.so/Q1-launch-plan-a1b2c3d4000040008000000000000002", last_edited_time: "2025-11-01T10:00:00.000Z", in_trash: false, properties: { Name: { id: "title", type: "title", title: [{ type: "text", plain_text: "Q1 launch plan" }] } } },
    ],
    next_cursor: null,
    has_more: false,
    type: "page_or_data_source",
  }),
  webflow: needs(bearer("WEBFLOW_TOKEN"), {
    items: [
      { id: "62b720ef280c7a7a3be8cabe", lastPublished: "2025-11-10T13:35:20.878Z", lastUpdated: "2025-11-10T13:30:00.000Z", createdOn: "2025-11-09T14:51:27.809Z", fieldData: { name: "Durable agents, explained", slug: "durable-agents-explained" }, isArchived: false, isDraft: false },
      { id: "62c880ef281c7b7b4cf9dabc", lastPublished: null, lastUpdated: "2025-11-14T09:00:00.000Z", createdOn: "2025-11-14T09:00:00.000Z", fieldData: { name: "Launch week recap", slug: "launch-week-recap" }, isArchived: false, isDraft: true },
    ],
    pagination: { limit: 2, offset: 0, total: 14 },
  }),
  mailchimp: needs(bearer("MAILCHIMP_API_KEY"), {
    lists: [
      { id: "a1b2c3d4e5", name: "Newsletter", stats: { member_count: 15200, unsubscribe_count: 310, open_rate: 41.2, click_rate: 3.1, campaign_last_sent: "2025-11-13T15:00:00+00:00" } },
      { id: "f6g7h8i9j0", name: "Product updates", stats: { member_count: 8400, unsubscribe_count: 95, open_rate: 46.8, click_rate: 5.4, campaign_last_sent: "2025-11-06T15:00:00+00:00" } },
    ],
    total_items: 2,
  }),
};

export { bearer, header, json, needs, none, query };
