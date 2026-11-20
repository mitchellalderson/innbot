import { Hono } from "hono";
import { serversForScope } from "../services/mcp";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { AgentSharing, CreateAgentBody, DeleteAgentBody, UpdateAgentBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { editable, inWs, mine, ours } from "../db/scope";
import { eventActor, me } from "../lib/tenant";
import { appendLedger } from "../lib/ledger";
import { oneShot } from "../inngest/models";
import { toolSpecsFor } from "../inngest/tools";
import {
  agentSummaries,
  createAgent,
  getAgent,
  getOwnAgentRow,
  getSharing,
  publishAgent,
  setSharing,
  updateAgentConfig,
} from "../services/agents";
import { ACTIVE_RUN } from "../services/channels";
import { getPackageRow, getVersion } from "../services/connectors";
import { toMemory } from "../services/map";
import { publishRoutine } from "../services/routines";
import { STARTERS } from "../seed/starters";
import { listPeople } from "../services/people";
import { bad, body, conflict, notFound } from "./http";
import { connectorIds, mcpServerIds } from "../services/toolReach";

const effectText: Record<string, string> = { read: "Never asks.", write: "Asks unless you chose Always allow.", destructive: "Asks every time." };

export const agentsApi = new Hono()
  .get("/starters", (c) => c.json(STARTERS.map(({ persona: _p, capabilities: _c, ...s }) => s)))
  .get("/agents", async (c) => c.json(await agentSummaries()))
  .get("/agents/:id", async (c) => {
    const a = await getAgent(c.req.param("id"));
    if (!a) throw notFound("Agent");
    return c.json(a);
  })
  .post("/agents", async (c) => {
    const b = await body(c, CreateAgentBody);
    const agent = await createAgent({ name: b.name, description: b.description, starter: b.starter, model: b.model, config: b.config });
    // Name-only creation (§2.1): the agent writes its starting role from its name and description
    // right away, then refines it from what the user says. Background, so creating stays instant.
    if (!b.starter && !b.config?.persona && !b.config?.role) void writeInitialRole(agent.id, b.name, b.description ?? null);
    return c.json(agent);
  })
  .patch("/agents/:id", async (c) => {
    const b = await body(c, UpdateAgentBody);
    const a = await updateAgentConfig(c.req.param("id"), b.config ?? {}, { name: b.name, description: b.description, avatar: b.avatar });
    if (!a) throw notFound("Agent");
    return c.json(a);
  })
  .post("/agents/:id/reinfer-role", async (c) => {
    const row = await getOwnAgentRow(c.req.param("id"));
    if (!row) throw notFound("Agent");
    const posts = await db()
      .select()
      .from(schema.posts)
      .where(inWs(schema.posts, eq(schema.posts.channelId, row.dmChannelId), eq(schema.posts.kind, "user")))
      .orderBy(desc(schema.posts.id))
      .limit(10);
    // Re-infer always gives an answer.
    const role = await oneShot({
      system: "Write a one or two sentence role for an AI agent from its name, description and what its user said to it. Plain, second person ('You …').",
      prompt: `Name: ${row.name}\nDescription: ${row.description ?? ""}\nUser messages:\n${posts.map((p) => `- ${p.text.slice(0, 400)}`).join("\n") || "(none yet)"}`,
      output: z.object({ role: z.string() }),
    })
      .then((r) => r.role)
      .catch(() => `You are ${row.name}. You help the user with ${row.description ?? "whatever they ask"}.`);
    return c.json(await updateAgentConfig(row.id, { role, roleLocked: true }));
  })
  .post("/agents/:id/archive", async (c) => {
    const row = await getOwnAgentRow(c.req.param("id"));
    if (!row) throw notFound("Agent");
    if (row.isDefault) throw bad("The default agent can't be archived.");
    await db().update(schema.agents).set({ archived: true, updatedAt: new Date() }).where(editable(schema.agents, eq(schema.agents.id, row.id)));
    // Archive pauses its routines.
    const paused = await db().update(schema.routines).set({ paused: true, pausedReason: "archived" }).where(mine(schema.routines, eq(schema.routines.agentId, row.id), eq(schema.routines.paused, false))).returning();
    paused.forEach(publishRoutine);
    await appendLedger({ kind: "agent", summary: `Archived ${row.name}`, actor: "user", ref: { type: "agent", id: row.id } });
    await publishAgent(row.id);
    return c.json(await getAgent(row.id));
  })
  .post("/agents/:id/unarchive", async (c) => {
    const row = await getOwnAgentRow(c.req.param("id"));
    if (!row) throw notFound("Agent");
    await db().update(schema.agents).set({ archived: false, updatedAt: new Date() }).where(editable(schema.agents, eq(schema.agents.id, row.id)));
    await appendLedger({ kind: "agent", summary: `Restored ${row.name}`, actor: "user", ref: { type: "agent", id: row.id } });
    await publishAgent(row.id);
    return c.json(await getAgent(row.id));
  })
  .get("/agents/:id/delete-impact", async (c) => c.json(await deleteImpact(c.req.param("id"))))
  .post("/agents/:id/delete", async (c) => {
    const id = c.req.param("id");
    const b = await body(c, DeleteAgentBody);
    const row = await getOwnAgentRow(id);
    if (!row) throw notFound("Agent");
    if (row.isDefault) throw bad("The default agent can't be deleted.");
    const impact = await deleteImpact(id);
    if (impact.blockers.length) throw conflict(impact.blockers.join(" "));
    for (const r of impact.routines) {
      const action = b.routineActions[r.id];
      if (!action) throw bad(`Choose what to do with the routine "${r.name}".`);
      if (action === "delete") {
        await db().update(schema.routines).set({ deleted: true, paused: true }).where(mine(schema.routines, eq(schema.routines.id, r.id)));
      } else {
        if (!(await getOwnAgentRow(action.reassignTo))) throw bad("Reassign to an agent that exists.");
        await db().update(schema.routines).set({ agentId: action.reassignTo }).where(mine(schema.routines, eq(schema.routines.id, r.id)));
      }
    }
    // History keeps showing a deleted agent's name.
    await db().update(schema.agents).set({ deleted: true, archived: true, updatedAt: new Date() }).where(editable(schema.agents, eq(schema.agents.id, id)));
    await db().delete(schema.channelMembers).where(inWs(schema.channelMembers, eq(schema.channelMembers.agentId, id)));
    await db().delete(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.agentId, id)));
    await appendLedger({ kind: "agent", summary: `Deleted ${row.name}`, actor: "user", ref: { type: "agent", id } });
    return c.json({ ok: true });
  })
  .get("/agents/:id/sharing", async (c) => {
    const row = await getOwnAgentRow(c.req.param("id"));
    if (!row) throw notFound("Agent");
    return c.json(await getSharing(row.id));
  })
  // Sharing is for use only (§13): whoever it's shared with can talk to it, never see its config.
  .put("/agents/:id/sharing", async (c) => {
    const row = await getOwnAgentRow(c.req.param("id"));
    if (!row) throw notFound("Agent");
    if (row.isDefault) throw bad("Your Home agent can't be shared.");
    if (row.archived) throw bad("Restore it before sharing it.");
    const b = await body(c, AgentSharing);
    const people = new Set((await listPeople()).map((p) => p.id));
    const unknown = b.userIds.filter((u) => !people.has(u));
    if (unknown.length) throw bad("Share only with people in this workspace.");
    const out = await setSharing(row, b);
    await publishAgent(row.id);
    return c.json(out);
  })
  .get("/agents/:id/recent-work", async (c) => {
    const id = c.req.param("id");
    if (!(await getOwnAgentRow(id))) throw notFound("Agent");
    const d = db();
    const batches = await d.select().from(schema.subagentBatches).where(inWs(schema.subagentBatches, eq(schema.subagentBatches.kind, "delegate"))).orderBy(desc(schema.subagentBatches.createdAt)).limit(100);
    const delegated = batches
      .filter((b) => b.children.some((ch) => ch.agentId === id))
      .slice(0, 20)
      .map((b) => ({ kind: "delegated" as const, title: `Worked on a hand-off`, channelId: b.channelId, postId: null, at: b.createdAt.toISOString() }));
    const routines = await d.select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.agentId, id)));
    const routineWork = routines
      .filter((r) => r.lastRun)
      .map((r) => ({ kind: "routine" as const, title: r.name, channelId: r.postToChannelId, postId: r.lastRun!.postId, at: r.lastRun!.at }));
    return c.json([...delegated, ...routineWork].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30));
  })
  .get("/agents/:id/memory", async (c) => {
    const id = c.req.param("id");
    // An agent's memory is its owner's to see (§13).
    if (!(await getOwnAgentRow(id))) throw notFound("Agent");
    const rows = await db()
      .select()
      .from(schema.memories)
      .where(
        ours(
          schema.memories,
          isNull(schema.memories.deletedAt),
          or(and(inArray(schema.memories.scope, ["agent_private", "agent_profile", "shared"]), eq(schema.memories.agentId, id)), and(eq(schema.memories.scope, "user_profile"), eq(schema.memories.userId, me()))),
        ),
      )
      .orderBy(desc(schema.memories.updatedAt));
    return c.json(rows.map(toMemory));
  })
  .get("/agents/:id/tools", async (c) => {
    const a = await getAgent(c.req.param("id"));
    if (!a || a.access !== "owner") throw notFound("Agent");
    const specs = toolSpecsFor({
      data: { actor: eventActor(), conversationId: "", agentId: a.id, configVersion: a.configVersion, channelId: "", runId: "", text: "", postId: null, from: "user", fromAgentId: null, tainted: false, hops: 0, parent: null, routineId: null },
      agent: (await getOwnAgentRow(a.id))!,
      config: a.config,
      channel: {} as never,
      conv: {} as never,
      isChild: false,
      isRoutine: false,
      connectors: [],
    });
    const out = specs
      .filter((s) => s.name !== "connector_call")
      .map((s) => {
        const eff = typeof s.effect === "string" ? s.effect : "read";
        return { name: s.name, source: "built-in", effect: eff, effectText: effectText[eff]! };
      });
    for (const pid of await connectorIds(a.config.toolScope)) {
      const pkg = await getPackageRow(pid);
      const v = pkg?.activeHash ? await getVersion(pkg.id, pkg.activeHash) : null;
      for (const t of v?.manifest.tools ?? []) {
        out.push({ name: `${pkg!.name}.${t.name}`, source: `connector ${pkg!.name}`, effect: t.effect, effectText: t.movesMoney ? "Refused: moves money." : effectText[t.effect]! });
      }
    }
    for (const srv of await serversForScope(await mcpServerIds(a.config.toolScope))) {
      for (const t of srv.lastTest?.tools ?? []) out.push({ name: `${srv.name}_${t.name}`, source: `MCP ${srv.name}`, effect: t.effect, effectText: effectText[t.effect]! });
    }
    return c.json(out);
  });

const deleteImpact = async (id: string) => {
  const d = db();
  const row = await getOwnAgentRow(id);
  if (!row) throw notFound("Agent");
  const blockers: string[] = [];
  const running = await d.select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.agentId, id), inArray(schema.runs.status, ACTIVE_RUN)));
  if (running.length) blockers.push(`${row.name} has ${running.length} run${running.length === 1 ? "" : "s"} working. Stop them first.`);
  const waiting = await d.select().from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.agentId, id), eq(schema.outbox.status, "queued")));
  if (waiting.length) blockers.push(`${waiting.length} write${waiting.length === 1 ? " is" : "s are"} waiting in the outbox.`);
  const routines = await d.select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.agentId, id), eq(schema.routines.deleted, false)));
  return { blockers, routines: routines.map((r) => ({ id: r.id, name: r.name })) };
};

/** A starting role from the name alone, so a new agent knows what it's for before the first message. */
const writeInitialRole = async (agentId: string, name: string, description: string | null) => {
  const role = await oneShot({
    system: "Write a one or two sentence starting role for a new AI agent from its name and description. Plain, specific, second person ('You …'). It will be refined as the user talks to it.",
    prompt: `Name: ${name}\nDescription: ${description ?? "(none)"}`,
    output: z.object({ role: z.string().max(400) }),
  }).catch(() => null);
  if (!role?.role) return;
  const current = await getAgent(agentId);
  // Only if nothing has set a role in the meantime.
  if (current && !current.config.role) await updateAgentConfig(agentId, { role: role.role, roleLocked: false });
};
