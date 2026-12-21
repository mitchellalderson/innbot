// The tools a run gets: the agent's tool scope from its frozen config, narrowed for children (§2.5).
import { ALWAYS_TOOLS } from "../../services/agents";
import type { RunCtx } from "../context";
import { builtinSpecs } from "./builtins";
import { connectorCall, connectorDraft, connectorSignIn, connectorTest } from "./connectors";
import { FILE_TOOLS, fileSpecs } from "./files";
import { delegate, delegateTeam, readReport, spawnSubagents } from "./team";
import { MANAGE_TOOL_NAMES, manageToolsFor } from "./manage";
import { inspectWork } from "./inspect";
import { proposeRoutineFix } from "./heal";
import { briefTeam } from "./brief";
import { askParent } from "./ask";
import { offerConnectionTool } from "./offer";
import { setWorkspaceContextTool } from "./workspace";
import { makeTool, type ToolSpec } from "./wrap";
import { mcpSpecsFor } from "./mcp";
import { MCP_TOOL_NAMES, mcpManageToolsFor } from "./mcpManage";

/** Children can never manage routines, set waits, build or activate tools, or hand work on. */
const CHILD_FORBIDDEN = new Set(["create_routine", "wait_until", "connector_draft", "connector_test", "connector_sign_in", "delegate", "delegate_team", "spawn_subagents", "read_report", "propose_channel", "brief_team", "offer_connection", "propose_routine_fix", "set_workspace_context", ...MANAGE_TOOL_NAMES, ...MCP_TOOL_NAMES]);

export const toolSpecsFor = (ctx: RunCtx): ToolSpec<never>[] => {
  const scope = ctx.config.toolScope;
  // The connectors it reaches, resolved when the run loaded ("all" means every active one).
  const pkgs = ctx.connectorIds ?? scope.packages;
  // File tools are always on: an agent can always read what the user sends it.
  const enabled = new Set([...scope.builtins, ...ALWAYS_TOOLS, ...FILE_TOOLS]);
  if (enabled.has("web_read")) enabled.add("web_read_text");

  const all: Record<string, ToolSpec<never>> = {
    ...(builtinSpecs as unknown as Record<string, ToolSpec<never>>),
    ...(fileSpecs as unknown as Record<string, ToolSpec<never>>),
    delegate: delegate as unknown as ToolSpec<never>,
    delegate_team: delegateTeam as unknown as ToolSpec<never>,
    spawn_subagents: spawnSubagents as unknown as ToolSpec<never>,
    read_report: readReport as unknown as ToolSpec<never>,
    inspect_work: inspectWork as unknown as ToolSpec<never>,
    propose_routine_fix: proposeRoutineFix as unknown as ToolSpec<never>,
    brief_team: briefTeam as unknown as ToolSpec<never>,
    ask_parent: askParent as unknown as ToolSpec<never>,
    offer_connection: offerConnectionTool as unknown as ToolSpec<never>,
    set_workspace_context: setWorkspaceContextTool as unknown as ToolSpec<never>,
    ...Object.fromEntries(manageToolsFor(ctx).map((t) => [t.name, t])),
    ...Object.fromEntries(mcpManageToolsFor(ctx).map((t) => [t.name, t])),
    connector_draft: connectorDraft as unknown as ToolSpec<never>,
    connector_test: connectorTest as unknown as ToolSpec<never>,
    connector_sign_in: connectorSignIn(pkgs) as unknown as ToolSpec<never>,
    ...(pkgs.length
      ? { connector_call: connectorCall(pkgs, ctx.connectors ?? [], !!ctx.data.parent?.readOnly) as unknown as ToolSpec<never> }
      : {}),
  };

  let names = Object.keys(all).filter(
    (n) =>
      enabled.has(n) ||
      (n === "connector_call" && pkgs.length > 0) ||
      // Whoever can call or build connectors can have the user sign in to one.
      (n === "connector_sign_in" && (pkgs.length > 0 || enabled.has("connector_draft"))) ||
      // Whoever can hand work out can read the rest of a cut report.
      (n === "read_report" && (enabled.has("delegate") || enabled.has("spawn_subagents"))) ||
      // Whoever can hand work to one teammate can split a question across several.
      (n === "delegate_team" && enabled.has("delegate")) ||
      // Workspace management: the Chief of Staff, and every agent for its own routines.
      MANAGE_TOOL_NAMES.includes(n) ||
      // MCP servers: propose an add (always asks) and list; the Chief of Staff also manages them.
      MCP_TOOL_NAMES.includes(n) ||
      // Every agent can look at its own work, and offer to connect a service it can't reach.
      n === "inspect_work" ||
      n === "offer_connection" ||
      // The Chief of Staff keeps what the workspace is about.
      (n === "set_workspace_context" && ctx.agent.isDefault) ||
      // Every agent can propose a fix for its own routine (only while the host has a diagnosis open).
      n === "propose_routine_fix" ||
      // Children can ask the agent that started them (§2.5).
      (n === "ask_parent" && !!ctx.data.parent) ||
      // Whoever can hand work out can also brief those colleagues.
      (n === "brief_team" && (enabled.has("delegate") || ctx.agent.isDefault)),
  );
  const parent = ctx.data.parent;
  if (parent) {
    names = names.filter((n) => !CHILD_FORBIDDEN.has(n));
    if (parent.toolAllowlist) names = names.filter((n) => parent.toolAllowlist!.includes(n) || ["memory_search", "search_history", "ask_parent", ...FILE_TOOLS].includes(n));
    if (!parent.mayPost) names = names.filter((n) => n !== "post_to_channel");
    // Read-only children keep connector_call, limited to read tools (enforced in the tool).
    if (parent.readOnly) names = names.filter((n) => n !== "create_routine" && n !== "doc_update");
  }
  return names.map((n) => all[n]!);
};

/**
 * Tools the SDK gives every agent's model unless the agent has its own of that name. These three end a
 * run or start a later one outside our approvals, waits and run rows, so they stay off: agents use
 * `wait_until`, `ask_parent` and their reply instead.
 */
export const SDK_TOOLS_OFF = ["wake", "cancel_wake", "request_input"];

/**
 * The SDK has no switch for its tools. It checks whether we have the name, then copies our tools with a
 * spread: a non-enumerable key passes the check and is never copied, so nobody gets the tool.
 */
export const withoutSdkTools = <T extends object>(tools: T): T => {
  for (const name of SDK_TOOLS_OFF) Object.defineProperty(tools, name, { value: undefined, enumerable: false });
  return tools;
};

export const buildTools = async (ctx: RunCtx) => {
  const out: Record<string, ReturnType<typeof makeTool>> = {};
  for (const spec of toolSpecsFor(ctx)) out[spec.name] = makeTool(spec, ctx);
  // MCP servers granted in the agent's scope (and enabled): `<server>_<tool>`, never shadowing ours.
  for (const spec of await mcpSpecsFor(ctx)) if (!out[spec.name]) out[spec.name] = makeTool(spec, ctx);
  return withoutSdkTools(out);
};

/** The write executor for an approved outbox item, using the agent's current tool scope. */
export const executorFor = (toolName: string, ctx: RunCtx) => {
  const spec = toolSpecsFor({ ...ctx, data: { ...ctx.data, parent: null } }).find((s) => s.name === toolName);
  if (!spec?.execute) return null;
  return (input: unknown, c: Parameters<NonNullable<typeof spec.execute>>[1]) => spec.execute!(input as never, c);
};
