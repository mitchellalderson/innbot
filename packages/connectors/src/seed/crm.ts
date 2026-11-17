// CRM and enrichment: Attio, HubSpot, Clay.
import type { ConnectorManifest } from "@innbot/shared";
import { defaultLimits, limit, readUntrusted, write, type SeedEntry } from "./define";

/** Docs: https://docs.attio.com/rest-api/endpoint-reference/records/search-records, people/upsert-a-person-record, notes/create-a-note */
const attio: ConnectorManifest = {
  name: "attio",
  title: "Attio",
  description:
    "Searches people and companies in Attio, creates or updates a person (by email) or company (by domain), and adds notes to records. Make an access token under Workspace settings → Developers with record and note read-write scopes.",
  hosts: ["api.attio.com/v2"],
  credentials: [{ name: "ATTIO_API_KEY", attach: { type: "bearer" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("search_records", "Find people and companies by name, email or domain.", {
      query: { type: "string" },
      objects: { type: "array", items: { type: "string", enum: ["people", "companies"] }, default: ["people", "companies"] },
      limit: limit(25, 10),
    }, ["query"]),
    write("upsert_record", "Create or update a person (matched by email) or a company (matched by domain). Safe to repeat.", {
      object: { type: "string", enum: ["people", "companies"] },
      email: { type: "string", description: "People: their email" },
      first_name: { type: "string" },
      last_name: { type: "string" },
      domain: { type: "string", description: "Companies: like acme.com" },
      name: { type: "string", description: "Companies: the company name" },
    }, ["object"], { idempotent: true }),
    write("add_note", "Add a markdown note to a person or company record.", {
      object: { type: "string", enum: ["people", "companies"] },
      record_id: { type: "string" },
      title: { type: "string" },
      content: { type: "string", maxLength: 10000 },
    }, ["object", "record_id", "title", "content"]),
  ],
  watches: [],
};

/**
 * Docs: https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm,
 * https://developers.hubspot.com/docs/api-reference/latest/crm/activities/notes/guide
 */
const hubspot: ConnectorManifest = {
  name: "hubspot",
  title: "HubSpot",
  description:
    "Searches HubSpot contacts and companies and adds notes to a contact. Use a Service Key (Settings → Integrations → Service Keys) or an existing private app token with contacts and companies read scopes, plus notes write.",
  hosts: ["api.hubapi.com/crm"],
  credentials: [{ name: "HUBSPOT_ACCESS_TOKEN", attach: { type: "bearer" } }],
  rateLimit: { requests: 4, perSeconds: 1 },
  limits: defaultLimits,
  tools: [
    readUntrusted("search_contacts", "Search contacts by name, email or company. Returns email, name, company, lifecycle stage and dates.", {
      query: { type: "string" },
      limit: limit(100, 10),
    }, ["query"]),
    readUntrusted("search_companies", "Search companies by name or domain.", {
      query: { type: "string" },
      limit: limit(100, 10),
    }, ["query"]),
    write("add_note", "Add a note to a contact's timeline.", {
      contact_id: { type: "string" },
      body: { type: "string", maxLength: 65536 },
    }, ["contact_id", "body"]),
  ],
  watches: [],
};

/**
 * Two Clay surfaces: the public API (table query, Enterprise only) and a table's webhook source
 * (send a row, any plan). Docs: https://developers.clay.com/tables, https://developers.clay.com/public-api/authentication,
 * https://www.university.clay.com/docs/webhook-integration-docs
 */
const clay: ConnectorManifest = {
  name: "clay",
  title: "Clay",
  description:
    "Sends rows into a Clay table through its webhook source, and reads rows back with Clay's table query API. Sending works on any plan: add an \"Import from webhook\" source to the table, turn on its auth token and set it as CLAY_WEBHOOK_TOKEN; the tool takes the webhook id from the end of its URL. Reading needs Clay Enterprise and an API key (CLAY_API_KEY).",
  hosts: ["api.clay.com/public/v0", "api.clay.com/v3/sources/webhook"],
  credentials: [
    { name: "CLAY_API_KEY", attach: { type: "header", header: "clay-api-key" }, hosts: ["api.clay.com/public/v0"] },
    { name: "CLAY_WEBHOOK_TOKEN", attach: { type: "header", header: "x-clay-webhook-auth" }, hosts: ["api.clay.com/v3/sources/webhook"] },
  ],
  rateLimit: { requests: 30, perSeconds: 60 },
  limits: defaultLimits,
  tools: [
    readUntrusted("query_table", "Read rows from a Clay table (Enterprise). Pick fields by name and optionally keep rows where a field is not empty.", {
      table_id: { type: "string", description: "Like t_0te9…, from the table's URL" },
      fields: { type: "array", items: { type: "string" }, description: "Field names to return" },
      non_empty: { type: "string", description: "Only rows where this field has a value" },
      limit: limit(100, 20),
    }, ["table_id", "fields"]),
    write("send_row", "Add one row to a Clay table through its webhook. Clay then runs the table's enrichments.", {
      webhook_id: { type: "string", description: "The last part of the webhook URL" },
      row: { type: "object", description: "Column name to value" },
    }, ["webhook_id", "row"]),
  ],
  watches: [],
};

export const crmSeeds: SeedEntry[] = [
  { manifest: attio, examples: [{ tool: "search_records", input: { query: "acme", limit: 2 } }] },
  { manifest: hubspot, examples: [{ tool: "search_contacts", input: { query: "ada", limit: 2 } }] },
  { manifest: clay, examples: [{ tool: "query_table", input: { table_id: "t_0te9abc", fields: ["Company Name", "Domain"], limit: 2 } }] },
];
