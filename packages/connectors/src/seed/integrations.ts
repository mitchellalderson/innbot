// Composio: one key, hundreds of apps (Gmail, Slack, Notion, Linear, Salesforce …). Composio holds each
// app's sign-in; innbot holds only the Composio key and decides what runs. Docs: https://docs.composio.dev
import type { ConnectorManifest } from "@innbot/shared";
import { defaultLimits, limit, readOwn, readUntrusted, type SeedEntry } from "./define";

const toolInput = {
  tool: { type: "string", description: "The Composio tool slug from search_tools, e.g. GMAIL_FETCH_EMAILS" },
  arguments: { type: "object", description: "The tool's inputs, as search_tools listed them" },
};

const composio: ConnectorManifest = {
  name: "composio",
  title: "Composio",
  description:
    "Hundreds of apps through one key: find a tool, connect the app with a sign-in link, and run it. Composio's own hints decide how each tool is treated: read-only tools run without asking, tools that change something ask first, tools that delete ask every time, and payment tools only read. Get an API key at platform.composio.dev → Settings.",
  hosts: ["backend.composio.dev/api/v3.1"],
  credentials: [{ name: "COMPOSIO_API_KEY", attach: { type: "header", header: "x-api-key" } }],
  rateLimit: { requests: 60, perSeconds: 60 },
  limits: { ...defaultLimits, timeoutMs: 60_000 },
  tools: [
    readOwn("search_tools", "Find Composio tools for a task. Returns each tool's slug, inputs, whether it needs a connected app, and which run tool to use.", {
      query: { type: "string", description: "What you want to do, e.g. 'send an email' or 'create a Linear issue'" },
      toolkit: { type: "string", description: "Limit to one app, e.g. gmail, slack, notion" },
      limit: limit(25, 10),
    }, ["query"]),
    readOwn("list_connections", "Apps connected to Composio, with their status (ACTIVE when ready).", {
      toolkit: { type: "string", description: "Only this app" },
    }),
    {
      name: "connect_app",
      description: "Get a sign-in link for the user to connect an app (gmail, slack, notion …). Share the link; nothing connects until they sign in.",
      effect: "write",
      untrusted: false,
      idempotent: true,
      movesMoney: false,
      input: { type: "object", properties: { toolkit: { type: "string", description: "The app, e.g. gmail" } }, required: ["toolkit"] },
    },
    readUntrusted("run_read_tool", "Run a Composio tool that Composio marks read-only (fetch emails, list issues, read a page). Refuses anything else.", toolInput, ["tool"]),
    {
      name: "run_tool",
      description: "Run a Composio tool that changes something: send, post, create or update. Asks the user first. Refuses tools that delete (use run_destructive_tool) and payment tools that aren't read-only.",
      effect: "write",
      untrusted: true,
      idempotent: false,
      movesMoney: false,
      input: { type: "object", properties: toolInput, required: ["tool"] },
    },
    {
      name: "run_destructive_tool",
      description: "Run a Composio tool that can delete or overwrite. Asks the user every time.",
      effect: "destructive",
      untrusted: true,
      idempotent: false,
      movesMoney: false,
      input: { type: "object", properties: toolInput, required: ["tool"] },
    },
  ],
  watches: [],
};

export const integrationSeeds: SeedEntry[] = [
  { manifest: composio, examples: [{ tool: "search_tools", input: { query: "send an email", toolkit: "gmail", limit: 2 } }] },
];
