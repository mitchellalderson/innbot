// MCP servers from chat (§3.5): an agent may propose adding a server, and the add always asks (even
// at full autonomy, never "always allow"). The Chief of Staff can also list, switch on and off and
// remove servers. Granting a server to an agent stays the user's, in the agent sheet.
//
// Keys never pass through chat: a credential is the name of a secret the user set (request_secret),
// and anything key-like in the input is refused with that offer.
import { NonRetriableError } from "inngest";
import { z } from "zod";
import { keysInUrl, looksLikeKey, McpServer, SecretName } from "@innbot/shared";
import { addServer, getServerByName, listServers, removeServer, updateServer } from "../../services/mcp";
import type { RunCtx } from "../context";
import type { ToolSpec } from "./wrap";

const refuse = (m: string): never => {
  throw new NonRetriableError(m);
};

const PLAIN_KEY = "Keys are never put in chat or in plain config. Ask the user for it with request_secret (give it a NAME_LIKE_THIS), then pass that name as `secret`.";

const McpAdd = z.object({
  name: McpServer.shape.name.describe("Short lowercase name; its tools are called <name>_<tool>"),
  url: z.string().url().describe("The server's Streamable HTTP URL (often ends in /mcp)"),
  auth: z.enum(["none", "bearer", "header", "oauth"]).default("none").describe("none, bearer (Authorization: Bearer <secret>), header (another header from a secret), or oauth (each person signs in)"),
  secret: z.string().optional().describe("For bearer or header: the NAME of a secret the user has set. Never the key itself."),
  header: z.string().optional().describe("For header: the header name, e.g. x-api-key"),
});
type McpAddIn = z.infer<typeof McpAdd>;

/** Pure: why this input can't be used, or null. Exported for tests. */
export const mcpAddProblem = (i: McpAddIn): string | null => {
  if (keysInUrl(i.url).length) return `The URL carries a key. ${PLAIN_KEY}`;
  if (i.secret !== undefined && !SecretName.safeParse(i.secret).success) return looksLikeKey(i.secret) ? `That looks like a key. ${PLAIN_KEY}` : "`secret` must be a secret's NAME_LIKE_THIS.";
  if ((i.auth === "bearer" || i.auth === "header") && !i.secret) return `This server needs a credential. ${PLAIN_KEY}`;
  if (i.auth === "header" && !i.header) return "Say which header carries the secret.";
  return null;
};

const authOf = (i: McpAddIn) =>
  i.auth === "bearer"
    ? { type: "bearer" as const, secret: i.secret! }
    : i.auth === "header"
      ? { type: "header" as const, header: i.header!, secret: i.secret! }
      : i.auth === "oauth"
        ? { type: "oauth" as const }
        : { type: "none" as const };

export const mcpAddTool: ToolSpec<McpAddIn> = {
  name: "mcp_add",
  description:
    "Propose adding a remote MCP server for the workspace. Always asks the user. It's tested before it's saved. It starts with no agent using it: tell the user to grant it in the agent's settings.",
  input: McpAdd,
  effect: "write",
  summary: (i) => `Add MCP server ${i.name} at ${i.url}${i.auth === "none" ? "" : i.auth === "oauth" ? " (each person signs in)" : ` (credential from secret ${i.secret})`}`,
  gate: async (i) => {
    const problem = mcpAddProblem(i);
    if (problem) refuse(problem);
    return { host: new URL(i.url).host, alwaysAsk: true, reason: "An agent adding an MCP server always asks." };
  },
  execute: async (i, c) => {
    const server = await addServer({ name: i.name, url: i.url, auth: authOf(i) }, c.run.agent.slug).catch((err) => refuse((err as Error).message));
    return { added: server.name, test: server.lastTest?.message ?? null, tools: server.lastTest?.tools.map((t) => `${server.name}_${t.name} (${t.effect})`) ?? [] };
  },
};

export const mcpListTool: ToolSpec<Record<string, never>> = {
  name: "mcp_list",
  description: "List the workspace's MCP servers: name, URL, on or off, last test, and which agents can use each.",
  input: z.object({}),
  effect: "read",
  summary: () => "List MCP servers",
  run: async () =>
    (await listServers()).map((s) => ({ name: s.name, url: s.url, enabled: s.enabled, auth: s.auth.type, lastTest: s.lastTest?.message ?? null, agents: s.agentIds.length })),
};

const McpSet = z.object({ name: z.string(), enabled: z.boolean() });
export const mcpSetEnabledTool: ToolSpec<z.infer<typeof McpSet>> = {
  name: "mcp_set_enabled",
  description: "Switch an MCP server on or off for every agent. Off means no agent gets its tools from the next run.",
  input: McpSet,
  effect: "write",
  summary: (i) => `Switch MCP server ${i.name} ${i.enabled ? "on" : "off"}`,
  execute: async (i, c) => {
    const row = await getServerByName(i.name);
    if (!row) refuse(`No MCP server ${i.name}.`);
    const s = await updateServer(row!.id, { enabled: i.enabled }, c.run.agent.slug);
    return { name: s.name, enabled: s.enabled };
  },
};

const McpRemove = z.object({ name: z.string() });
export const mcpRemoveTool: ToolSpec<z.infer<typeof McpRemove>> = {
  name: "mcp_remove",
  description: "Remove an MCP server. Agents that used it lose its tools.",
  input: McpRemove,
  effect: "destructive",
  summary: (i) => `Remove MCP server ${i.name}`,
  gate: async () => ({ reason: "Removes an MCP server for everyone." }),
  execute: async (i, c) => {
    const row = await getServerByName(i.name);
    if (!row) refuse(`No MCP server ${i.name}.`);
    return { removed: await removeServer(row!.id, c.run.agent.slug) };
  },
};

export const MCP_TOOL_NAMES = ["mcp_add", "mcp_list", "mcp_set_enabled", "mcp_remove"];

/** Every top-level agent can propose an add and list; the Chief of Staff also switches and removes. */
export const mcpManageToolsFor = (run: RunCtx): ToolSpec<never>[] =>
  [mcpAddTool, mcpListTool, ...(run.agent.isDefault ? [mcpSetEnabledTool, mcpRemoveTool] : [])] as unknown as ToolSpec<never>[];
