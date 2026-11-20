// MCP tools in a run (§3.5): the servers in the agent's tool scope that are enabled, built with
// `tool.mcp()` and passed through our effect-aware wrapper, so they ask like every other write.
//
// - Names are `<server>_<tool>` (the SDK's naming), results are untrusted (they taint the run).
// - Effect comes from the server's annotations: readOnlyHint → read, destructiveHint → destructive,
//   and anything the server doesn't mark read-only is a write, so it asks (§3.4).
// - The tool list is read once per run in a step, as tool.mcp does, so a replay sees what the model saw.
// - An approval covers exactly what was shown: the tool, its server's host and the exact input.
import { step } from "inngest";
import { z } from "zod";
import { mcpEffect } from "@innbot/shared";
import { bus } from "../../lib/bus";
import { truncate } from "../../lib/ids";
import { actor, fromEventActor } from "../../lib/tenant";
import { createPost } from "../../services/channels";
import { internals, sdkServer, serversForScope, type Listing, type McpRow } from "../../services/mcp";
import type { RunCtx } from "../context";
import type { ToolRunCtx, ToolSpec } from "./wrap";
import { mcpServerIds } from "../../services/toolReach";

const sanitise = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_");
const anyInput = z.record(z.string(), z.unknown());
type Built = ReturnType<ReturnType<typeof internals>["~build"]>[string];

const describe = (d: unknown): string => {
  if (typeof d === "string") return d;
  if (d && typeof d === "object") return Object.values(d as Record<string, unknown>).filter((v) => typeof v === "string").join(" ");
  return "";
};

const runActor = (ctx: RunCtx) => (ctx.data.actor ? fromEventActor(ctx.data.actor) : actor());

const toolCtx = (c: ToolRunCtx) => ({ signal: AbortSignal.timeout(30_000), idempotencyKey: c.callId, runId: c.runId });

/** One tool of a server as our ToolSpec. Exported for tests. */
export const mcpSpec = (row: Pick<McpRow, "name" | "url">, key: string, built: Built, info: Listing["tools"][number] | undefined): ToolSpec<Record<string, unknown>> => {
  const toolName = info?.name ?? key.slice(row.name.length + 1);
  const effect = key === `${row.name}_connect` ? "read" : mcpEffect(info?.annotations);
  const host = (() => {
    try {
      return new URL(row.url).host;
    } catch {
      return null;
    }
  })();
  const call = (input: Record<string, unknown>, c: ToolRunCtx) => built.run(input, toolCtx(c));
  return {
    name: key,
    description: truncate(describe(built.description) || `${toolName} on the ${row.name} MCP server.`, 1000),
    input: anyInput,
    inputSchema: (built.input as Record<string, unknown>) ?? { type: "object", properties: {} },
    effect,
    summary: (i) => `${row.name} · ${toolName} ${truncate(JSON.stringify(i ?? {}), 160)}`,
    untrusted: () => `MCP server ${row.name}`,
    ...(effect === "read"
      ? { run: call }
      : {
          gate: async () => ({
            host,
            target: `mcp:${row.name}/${toolName}`,
            reason:
              effect === "destructive"
                ? `${row.name} marks ${toolName} as destructive.`
                : info?.annotations?.readOnlyHint === false
                  ? `${row.name} says ${toolName} changes things.`
                  : `${row.name} doesn't say ${toolName} is read-only, so it asks.`,
          }),
          execute: call,
        }),
  };
};

/** Tells the person to sign in, outside the model: an app-wide card and a pointer in the channel. */
const signInHook = (ctx: RunCtx, row: McpRow) => async ({ url }: { url: string; server: string }) => {
  bus.publish({ type: "signin.requested", id: `mcp_${row.id}_${ctx.data.runId}`, service: row.name, url, waiting: 0 });
  await createPost({
    channelId: ctx.channel.id,
    kind: "needs_you",
    text: `${ctx.agent.name} needs you to sign in to ${row.name}. Use the sign-in card, or Library › MCP servers.`,
    authorAgentId: ctx.agent.id,
    needsYou: true,
    attachments: [],
    runId: ctx.data.runId,
  });
};

const buildServerSpecs = (ctx: RunCtx, row: McpRow, listing: Listing & { error?: string }) => {
  const srv = internals(sdkServer(row, { actor: runActor(ctx), onNeedsAuthorization: signInHook(ctx, row) }));
  if (listing.error) return [];
  const built = srv["~build"](row.name, listing);
  return Object.entries(built).map(([key, b]) => mcpSpec(row, key, b, listing.tools.find((x) => `${row.name}_${sanitise(x.name)}` === key)));
};

/** The MCP tools this run gets. Lists each granted, enabled server's tools in a step. */
export const mcpSpecsFor = async (ctx: RunCtx): Promise<ToolSpec<never>[]> => {
  const rows = await serversForScope(await mcpServerIds(ctx.config.toolScope));
  const out: ToolSpec<never>[] = [];
  for (const row of rows) {
    const listing = await step.run({ id: `mcp:${row.name}:list`, name: `List ${row.name} tools` }, async (): Promise<Listing & { error?: string }> => {
      try {
        return await internals(sdkServer(row, { actor: runActor(ctx) }))["~list"](row.name);
      } catch (err) {
        // A server that's down costs its tools for this run, not the run.
        return { tools: [], error: String((err as Error)?.message ?? err).slice(0, 300) };
      }
    });
    out.push(...(buildServerSpecs(ctx, row, listing as Listing & { error?: string }) as unknown as ToolSpec<never>[]));
  }
  const parent = ctx.data.parent;
  if (!parent) return out;
  return out.filter((s) => (!parent.toolAllowlist || parent.toolAllowlist.includes(s.name)) && (!parent.readOnly || s.effect === "read"));
};

/**
 * The executor for an approved MCP write waiting in the outbox. Only if the server is still enabled,
 * still in the agent's scope and still at the same host the approval showed.
 */
export const mcpExecutorFor = async (toolName: string, ctx: RunCtx, approvedHost: string | null) => {
  const rows = (await serversForScope(await mcpServerIds(ctx.config.toolScope))).filter((r) => toolName.startsWith(`${r.name}_`)).sort((a, b) => b.name.length - a.name.length);
  const row = rows[0];
  if (!row) return null;
  if (approvedHost && new URL(row.url).host !== approvedHost) return null;
  const srv = internals(sdkServer(row, { actor: runActor(ctx) }));
  const listing = await srv["~list"](row.name);
  const built = srv["~build"](row.name, listing)[toolName];
  if (!built) return null;
  return (input: unknown, c: ToolRunCtx) => built.run(input, toolCtx(c));
};
