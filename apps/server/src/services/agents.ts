import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Agent, AgentConfig, AgentSummary, FleetStatus } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, owned, tenant } from "../db/scope";
import { bus } from "../lib/bus";
import { newId, slugify } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { starterById } from "../seed/starters";
import { getSettings } from "./settings";

export const BUILTIN_TOOLS = [
  "post_to_channel",
  "search_history",
  "memory_save",
  "memory_search",
  "request_secret",
  "web_read",
  "web_search",
  "delegate",
  "spawn_subagents",
  "propose_channel",
  "create_routine",
  "wait_until",
  "connector_call",
  "connector_draft",
  "connector_test",
] as const;

/** Every agent keeps these regardless of its tool scope (§2.1). */
export const ALWAYS_TOOLS = ["post_to_channel", "search_history", "memory_save", "memory_search", "doc_read", "doc_update", "request_secret"];

const COLORS = ["#7147f1", "#1365d6", "#ba4210", "#0f7b6c", "#b4235a", "#8a5a00", "#3f6212", "#57534e"];
export const avatarFor = (seed: string) => {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { seed, color: COLORS[h % COLORS.length]! };
};

type AgentRow = typeof schema.agents.$inferSelect;

export const getAgentRow = async (id: string) => {
  const [row] = await db().select().from(schema.agents).where(mine(schema.agents, eq(schema.agents.id, id)));
  return row ?? null;
};

export const configAt = async (agentId: string, version: number): Promise<AgentConfig | null> => {
  const [row] = await db()
    .select()
    .from(schema.agentConfigVersions)
    .where(inWs(schema.agentConfigVersions, eq(schema.agentConfigVersions.agentId, agentId), eq(schema.agentConfigVersions.version, version)));
  return row?.config ?? null;
};

export const toAgent = async (row: AgentRow): Promise<Agent> => {
  const config = (await configAt(row.id, row.configVersion))!;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    avatar: row.avatar,
    isDefault: row.isDefault,
    starter: row.starter,
    archived: row.archived,
    deleted: row.deleted,
    config,
    configVersion: row.configVersion,
    dmChannelId: row.dmChannelId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
};

export const getAgent = async (id: string) => {
  const row = await getAgentRow(id);
  return row ? toAgent(row) : null;
};

export const listAgentRows = async (includeDeleted = false) => {
  const rows = await db().select().from(schema.agents).where(mine(schema.agents)).orderBy(schema.agents.createdAt);
  return includeDeleted ? rows : rows.filter((r) => !r.deleted);
};

export const defaultAgentRow = async () => {
  const [row] = await db().select().from(schema.agents).where(mine(schema.agents, eq(schema.agents.isDefault, true)));
  return row ?? null;
};

/** Fleet status, first match wins (§9). The server is online by definition. */
export const agentSummaries = async (): Promise<AgentSummary[]> => {
  const d = db();
  const rows = await listAgentRows();
  const pendingApprovals = await d
    .select({ agentId: schema.approvals.askingAgentId, n: sql<number>`count(*)::int` })
    .from(schema.approvals)
    .where(inWs(schema.approvals, eq(schema.approvals.status, "pending")))
    .groupBy(schema.approvals.askingAgentId);
  const pendingSecrets = await d
    .select({ agentId: schema.secretRequests.agentId, n: sql<number>`count(*)::int` })
    .from(schema.secretRequests)
    .where(inWs(schema.secretRequests, eq(schema.secretRequests.status, "pending")))
    .groupBy(schema.secretRequests.agentId);
  const active = await d
    .select({ agentId: schema.runs.agentId })
    .from(schema.runs)
    .where(inWs(schema.runs, inArray(schema.runs.status, ["queued", "running", "waiting_approval", "waiting_children"])));
  const recent = await d
    .select({ agentId: schema.runs.agentId })
    .from(schema.runs)
    .where(inWs(schema.runs, eq(schema.runs.status, "completed"), gt(schema.runs.endedAt, new Date(Date.now() - 10 * 60_000))));
  const budget = await d
    .select({ agentId: schema.routines.agentId })
    .from(schema.routines)
    .where(mine(schema.routines, eq(schema.routines.paused, true), eq(schema.routines.pausedReason, "budget")));
  const dmIds = rows.map((r) => r.dmChannelId);
  const unreadSet = await unreadChannels(dmIds);

  const waiting = new Map<string, number>();
  for (const p of [...pendingApprovals, ...pendingSecrets]) waiting.set(p.agentId, (waiting.get(p.agentId) ?? 0) + p.n);
  const has = (list: { agentId: string }[], id: string) => list.some((x) => x.agentId === id);

  return rows.map((r) => {
    const w = waiting.get(r.id) ?? 0;
    let status: FleetStatus = "idle";
    if (w > 0) status = "needs_you";
    else if (has(active, r.id)) status = "working";
    else if (has(budget, r.id)) status = "over_budget";
    else if (r.archived) status = "archived";
    else if (has(recent, r.id)) status = "done_recently";
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      avatar: r.avatar,
      isDefault: r.isDefault,
      archived: r.archived,
      dmChannelId: r.dmChannelId,
      status,
      waitingCount: w,
      unread: unreadSet.has(r.dmChannelId),
    };
  });
};

export const publishAgent = async (id: string) => {
  const s = (await agentSummaries()).find((a) => a.id === id);
  if (s) bus.publish({ type: "agent.updated", agent: s });
};

/** Channels whose newest non-user post is after the read cursor. */
export const unreadChannels = async (channelIds: string[]) => {
  if (channelIds.length === 0) return new Set<string>();
  const d = db();
  const chans = await d.select().from(schema.channels).where(mine(schema.channels, inArray(schema.channels.id, channelIds)));
  const latest = await d
    .select({ channelId: schema.posts.channelId, max: sql<string>`max(${schema.posts.id})` })
    .from(schema.posts)
    .where(inWs(schema.posts, inArray(schema.posts.channelId, channelIds), sql`${schema.posts.kind} <> 'user'`))
    .groupBy(schema.posts.channelId);
  const out = new Set<string>();
  for (const l of latest) {
    const ch = chans.find((c) => c.id === l.channelId);
    if (ch && l.max && (!ch.lastReadPostId || l.max > ch.lastReadPostId)) out.add(ch.id);
  }
  return out;
};

const uniqueSlug = async (base: string) => {
  const rows = await db().select({ slug: schema.agents.slug }).from(schema.agents).where(mine(schema.agents));
  const taken = new Set(rows.map((r) => r.slug));
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
  return slug;
};

export const defaultConfig = async (over: Partial<AgentConfig> = {}): Promise<AgentConfig> => {
  const settings = await getSettings();
  return {
    persona: "",
    role: null,
    roleLocked: false,
    model: settings.defaultModel,
    fallbacks: [],
    subAgentModel: null,
    toolScope: { builtins: [...BUILTIN_TOOLS], packages: [], mcpServers: [], skills: null },
    memoryMode: "private",
    autonomyCeiling: null,
    canHandTo: [],
    workingFolder: null,
    codeMode: false,
    ...over,
  };
};

export const createAgent = async (input: {
  name: string;
  description?: string | null;
  starter?: string | null;
  model?: string;
  config?: Partial<AgentConfig>;
  isDefault?: boolean;
  slug?: string;
  actor?: string;
}): Promise<Agent> => {
  const d = db();
  const starter = starterById(input.starter);
  const id = newId("agt");
  const slug = await uniqueSlug(input.slug ?? slugify(input.name));
  const dmId = newId("chn");

  // Starters reach each other (§2.4).
  let canHandTo: string[] = [];
  if (starter) {
    const others = (await listAgentRows()).filter((a) => a.starter && !a.archived);
    canHandTo = others.map((a) => a.id);
  }
  const config = await defaultConfig({
    persona: starter?.persona ?? "",
    autonomyCeiling: starter?.autonomyCeiling ?? null,
    canHandTo,
    ...(input.model ? { model: input.model } : {}),
    ...(input.config ?? {}),
  });

  await d.transaction(async (tx) => {
    await tx.insert(schema.agents).values({
      ...owned(),
      id,
      slug,
      name: input.name,
      description: input.description ?? starter?.description ?? null,
      avatar: avatarFor(slug),
      isDefault: input.isDefault ?? false,
      starter: starter?.id ?? null,
      dmChannelId: dmId,
      configVersion: 1,
    });
    await tx.insert(schema.agentConfigVersions).values({ ...tenant(), agentId: id, version: 1, config });
    await tx.insert(schema.channels).values({
      ...owned(),
      id: dmId,
      kind: input.isDefault ? "home" : "dm",
      title: input.isDefault ? "Home" : input.name,
      agentId: id,
      leadAgentId: id,
    });
    await tx.insert(schema.channelMembers).values({ ...tenant(), channelId: dmId, agentId: id });
    // Other starter agents can now hand work to this one too.
    if (starter) {
      for (const otherId of canHandTo) {
        const other = await tx.select().from(schema.agents).where(mine(schema.agents, eq(schema.agents.id, otherId)));
        const o = other[0];
        if (!o) continue;
        const [cv] = await tx
          .select()
          .from(schema.agentConfigVersions)
          .where(inWs(schema.agentConfigVersions, eq(schema.agentConfigVersions.agentId, otherId), eq(schema.agentConfigVersions.version, o.configVersion)));
        if (!cv || cv.config.canHandTo.includes(id)) continue;
        const next = { ...cv.config, canHandTo: [...cv.config.canHandTo, id] };
        await tx.insert(schema.agentConfigVersions).values({ ...tenant(), agentId: otherId, version: o.configVersion + 1, config: next });
        await tx.update(schema.agents).set({ configVersion: o.configVersion + 1, updatedAt: new Date() }).where(mine(schema.agents, eq(schema.agents.id, otherId)));
      }
    }
  });
  // Every topic channel's default agent is always present: nothing to do; Home is the default's DM.
  await appendLedger({ kind: "agent", summary: `Created agent ${input.name}`, actor: input.actor ?? "user", ref: { type: "agent", id } });
  const agent = (await getAgent(id))!;
  await publishAgent(id);
  return agent;
};

/** Writes a new immutable config version. Runs already started keep theirs. */
export const updateAgentConfig = async (id: string, patch: Partial<AgentConfig>, meta: { name?: string; description?: string | null; avatar?: { seed: string; color: string } } = {}) => {
  const row = await getAgentRow(id);
  if (!row) return null;
  const current = (await configAt(id, row.configVersion))!;
  const hasConfig = Object.keys(patch).length > 0;
  const next = { ...current, ...patch, toolScope: { ...current.toolScope, ...(patch.toolScope ?? {}) } };
  const version = hasConfig ? row.configVersion + 1 : row.configVersion;
  await db().transaction(async (tx) => {
    if (hasConfig) await tx.insert(schema.agentConfigVersions).values({ ...tenant(), agentId: id, version, config: next });
    await tx
      .update(schema.agents)
      .set({
        configVersion: version,
        updatedAt: new Date(),
        ...(meta.name !== undefined ? { name: meta.name } : {}),
        ...(meta.description !== undefined ? { description: meta.description } : {}),
        ...(meta.avatar ? { avatar: meta.avatar } : {}),
      })
      .where(mine(schema.agents, eq(schema.agents.id, id)));
    if (meta.name !== undefined && !row.isDefault) {
      await tx.update(schema.channels).set({ title: meta.name }).where(mine(schema.channels, eq(schema.channels.id, row.dmChannelId)));
    }
  });
  if (patch.autonomyCeiling !== undefined && patch.autonomyCeiling !== current.autonomyCeiling) {
    await appendLedger({ kind: "agent", summary: `${row.name}: autonomy ceiling set to ${patch.autonomyCeiling ?? "global"}`, actor: "user", ref: { type: "agent", id } });
  }
  await publishAgent(id);
  return getAgent(id);
};

export const recentlyDoneRuns = async (agentId: string) =>
  db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.agentId, agentId))).orderBy(desc(schema.runs.startedAt)).limit(20);
