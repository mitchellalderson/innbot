// Analytics, SEO and data: Hex, Google Analytics 4, Search Console, Ahrefs, Airtable.
import type { ConnectorManifest } from "@innbot/shared";
import { defaultLimits, limit, readOwn, readUntrusted, write, type SeedEntry } from "./define";

/** Docs: https://learn.hex.tech/docs/api/api-reference (OpenAPI: https://static.hex.site/openapi.json) */
const hex: ConnectorManifest = {
  name: "hex",
  title: "Hex",
  description:
    "Lists Hex projects, runs a published project with inputs, and checks a run's status. Needs a Hex Team or Enterprise plan and a workspace token (Settings → API keys). Results stay in Hex: the run status links to them. EU or single-tenant workspaces: change the host.",
  hosts: ["app.hex.tech/api/v1"],
  credentials: [{ name: "HEX_API_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readOwn("list_projects", "Projects in the workspace, most recently edited first, with their ids and status.", {
      limit: limit(100, 25),
    }),
    write("run_project", "Run the published version of a project, optionally with input values. Returns a run id and link.", {
      project_id: { type: "string" },
      inputs: { type: "object", description: "Input parameter name to value" },
      update_published_results: { type: "boolean", default: false },
    }, ["project_id"]),
    readOwn("get_run", "Status of a project run: pending, running, completed, errored or killed, with timings.", {
      project_id: { type: "string" },
      run_id: { type: "string" },
    }, ["project_id", "run_id"]),
  ],
  watches: [],
};

/** Docs: https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport */
const ga4: ConnectorManifest = {
  name: "google-analytics",
  title: "Google Analytics",
  description:
    "Runs Google Analytics 4 reports (Data API): any metrics by any dimensions over a date range, and who is on the site now. Paste an access token with the analytics.readonly scope, for example from Google's OAuth Playground; it lasts about an hour. Sign-in isn't supported yet.",
  hosts: ["analyticsdata.googleapis.com/v1beta"],
  credentials: [{ name: "GOOGLE_ANALYTICS_ACCESS_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readOwn("run_report", "A report for a GA4 property: metrics (like activeUsers, sessions, conversions) by dimensions (like date, sessionSource, pagePath).", {
      property_id: { type: "string", description: "Numeric GA4 property id" },
      metrics: { type: "array", items: { type: "string" }, default: ["activeUsers", "sessions"] },
      dimensions: { type: "array", items: { type: "string" }, default: ["date"] },
      start_date: { type: "string", default: "28daysAgo", description: "YYYY-MM-DD, or relative like 7daysAgo" },
      end_date: { type: "string", default: "today" },
      limit: limit(1000, 100),
    }, ["property_id"]),
    readOwn("realtime_report", "Active users in the last 30 minutes, by a dimension like country or unifiedScreenName.", {
      property_id: { type: "string" },
      dimension: { type: "string", default: "country" },
      limit: limit(100, 10),
    }, ["property_id"]),
  ],
  watches: [],
};

/** Docs: https://developers.google.com/webmaster-tools/v1/searchanalytics/query, /v1/sites/list */
const searchConsole: ConnectorManifest = {
  name: "search-console",
  title: "Search Console",
  description:
    "Google Search performance for your sites: clicks, impressions, CTR and position by query, page, country or date. Paste an access token with the webmasters.readonly scope, for example from Google's OAuth Playground; it lasts about an hour. Sign-in isn't supported yet.",
  hosts: ["www.googleapis.com/webmasters/v3"],
  credentials: [{ name: "SEARCH_CONSOLE_ACCESS_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readOwn("search_analytics", "Top rows by clicks for a site and date range. Data lags two to three days.", {
      site_url: { type: "string", description: "Like https://www.inngest.com/ or sc-domain:inngest.com" },
      start_date: { type: "string", description: "YYYY-MM-DD; defaults to 28 days ago" },
      end_date: { type: "string", description: "YYYY-MM-DD; defaults to 3 days ago" },
      dimensions: { type: "array", items: { type: "string", enum: ["query", "page", "country", "device", "date"] }, default: ["query"] },
      limit: limit(1000, 25),
    }, ["site_url"]),
    readOwn("list_sites", "Sites this token can see, with permission levels.", {}),
  ],
  watches: [],
};

/** Docs: https://docs.ahrefs.com/api/docs (OpenAPI: https://docs.ahrefs.com/openapi.json). Chosen over Semrush, whose v3 domain reports are deprecated and return CSV. */
const ahrefs: ConnectorManifest = {
  name: "ahrefs",
  title: "Ahrefs",
  description:
    "SEO numbers from Ahrefs Site Explorer: domain rating, backlink and referring-domain counts, and top organic keywords. Needs an Ahrefs plan with API access and an API key. Each call uses API units (at least 50).",
  hosts: ["api.ahrefs.com/v3"],
  credentials: [{ name: "AHREFS_API_KEY", attach: { type: "bearer" } }],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readOwn("domain_overview", "Domain rating, Ahrefs rank, live backlinks and referring domains for a domain.", {
      domain: { type: "string" },
      date: { type: "string", description: "YYYY-MM-DD; defaults to today" },
    }, ["domain"]),
    readOwn("organic_keywords", "Keywords a domain ranks for, by estimated traffic.", {
      domain: { type: "string" },
      country: { type: "string", default: "us", description: "Two-letter country code" },
      date: { type: "string", description: "YYYY-MM-DD; defaults to today" },
      limit: limit(100, 20),
    }, ["domain"]),
  ],
  watches: [],
};

/** Docs: https://airtable.com/developers/web/api/list-records, /create-records */
const airtable: ConnectorManifest = {
  name: "airtable",
  title: "Airtable",
  description:
    "Lists records in an Airtable table, with an optional formula filter, and creates records. Make a personal access token with data.records:read and data.records:write for the bases it should use.",
  hosts: ["api.airtable.com/v0"],
  credentials: [{ name: "AIRTABLE_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 5, perSeconds: 1 },
  limits: defaultLimits,
  tools: [
    readUntrusted("list_records", "Records from a table or view, optionally filtered by an Airtable formula.", {
      base_id: { type: "string", description: "Like appXXXXXXXXXXXXXX" },
      table: { type: "string", description: "Table name or id" },
      filter_formula: { type: "string", description: "Like {Status} = 'Published'" },
      view: { type: "string" },
      limit: limit(100, 20),
    }, ["base_id", "table"]),
    write("create_records", "Create up to 10 records in a table.", {
      base_id: { type: "string" },
      table: { type: "string" },
      records: { type: "array", items: { type: "object", description: "Field name to value" }, minItems: 1, maxItems: 10 },
    }, ["base_id", "table", "records"]),
  ],
  watches: [],
};

export const analyticsSeeds: SeedEntry[] = [
  { manifest: hex, examples: [{ tool: "list_projects", input: { limit: 2 } }] },
  { manifest: ga4, examples: [{ tool: "run_report", input: { property_id: "123456789", limit: 2 } }] },
  {
    manifest: searchConsole,
    examples: [{ tool: "search_analytics", input: { site_url: "sc-domain:inngest.com", start_date: "2025-10-17", end_date: "2025-11-13", limit: 2 } }],
  },
  { manifest: ahrefs, examples: [{ tool: "domain_overview", input: { domain: "ahrefs.com", date: "2025-11-15" } }] },
  { manifest: airtable, examples: [{ tool: "list_records", input: { base_id: "appContent0001", table: "Posts", limit: 2 } }] },
];
