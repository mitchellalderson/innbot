import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Agent, AgentConfig, AgentSharing, AgentSummary, FleetStatus } from "@innbot/shared";
import { db, schema } from "../db/client";
import { readMarkers } from "./channelReads";
import { editable, inWs, mine, owned, TEAM_OWNER, tenant, usable } from "../db/scope";
import { actor, me } from "../lib/tenant";
import { listPeople, namesOf } from "./people";
import { bus } from "../lib/bus";
import { newId, slugify } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { starterById } from "../seed/starters";
import { getSettings } from "./settings";
import { summariseRole } from "./roleSummary";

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

/** The workspace's team owns it (the starter agents): everyone uses it, admins change it. */
export const isTeam = (row: Pick<AgentRow, "ownerUserId">) => row.ownerUserId === TEAM_OWNER;

/** The current user may change it: their own agent, or a team agent when they are an admin. */
export const canEdit = (row: Pick<AgentRow, "ownerUserId">) =>
  row.ownerUserId === me() || (isTeam(row) && ["owner", "admin"].includes(actor().role));

/**
 * The current user's DM with an agent. The owner's is on the agent row; everyone else (a team agent's
 * users, or someone it is shared with) gets their own private one, made the first time it's needed
 * (a DM is keyed by agent and user, §5). The team's Chief of Staff is each person's Home.
 */
export const dmChannelFor = async (row: AgentRow): Promise<string> => {
  if (row.ownerUserId === me()) return row.dmChannelId;
  const c = schema.channels;
  const kind = row.isDefault && isTeam(row) ? ("home" as const) : ("dm" as const);
  const find = async () =>
    (await db().select({ id: c.id }).from(c).where(mine(c, eq(c.kind, kind), eq(c.agentId, row.id))).orderBy(c.createdAt))[0]?.id ?? null;
  const found = await find();
  if (found) return found;
  const id = newId("chn");
  await db()
    .insert(c)
    .values({ ...owned(), id, kind, title: kind === "home" ? "Home" : row.name, agentId: row.id, leadAgentId: row.id })
    .onConflictDoNothing();
  const made = await find();
  if (made === id) await db().insert(schema.channelMembers).values({ ...tenant(), channelId: id, agentId: row.id }).onConflictDoNothing();
  return made ?? id;
};

/** The row with `dmChannelId` set to the current user's own DM with it (a team agent has one per person). */
export const withMyDm = async (row: AgentRow): Promise<AgentRow> => (row.ownerUserId === me() ? row : { ...row, dmChannelId: await dmChannelFor(row) });

/** An agent the current user may use: their own, the team's, or shared with them (accounts phase 2). */
export const getAgentRow = async (id: string) => {
  const [row] = await db().select().from(schema.agents).where(usable(schema.agents, eq(schema.agents.id, id)));
  return row ? withMyDm(row) : null;
};

/** An agent the current user may change: for config, archive and delete. Team agents: admins only. */
export const getOwnAgentRow = async (id: string) => {
  const [row] = await db().select().from(schema.agents).where(editable(schema.agents, eq(schema.agents.id, id)));
  return row ? withMyDm(row) : null;
};

/** Config as someone with use access sees it: nothing (§13). */
export const HIDDEN_CONFIG: AgentConfig = {
  persona: "",
  role: null,
  roleLocked: true,
  model: "",
  fallbacks: [],
  subAgentModel: null,
  toolScope: { builtins: [], packages: [], mcpServers: [], skills: [] },
  memoryMode: "private",
  autonomyCeiling: null,
  canHandTo: [],
  workingFolder: null,
  codeMode: false,
};

export const configAt = async (agentId: string, version: number): Promise<AgentConfig | null> => {
  const [row] = await db()
    .select()
    .from(schema.agentConfigVersions)
    .where(inWs(schema.agentConfigVersions, eq(schema.agentConfigVersions.agentId, agentId), eq(schema.agentConfigVersions.version, version)));
  return row?.config ?? null;
};

export const toAgent = async (row: AgentRow): Promise<Agent> => {
  const own = canEdit(row);
  const config = own ? (await configAt(row.id, row.configVersion))! : HIDDEN_CONFIG;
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
    dmChannelId: await dmChannelFor(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    access: own ? "owner" : "use",
    ownerName: own || isTeam(row) ? null : (await namesOf([row.ownerUserId])).get(row.ownerUserId) ?? null,
    team: isTeam(row),
  };
};

export const getAgent = async (id: string) => {
  const row = await getAgentRow(id);
  return row ? toAgent(row) : null;
};

/** Agents the current user may use (the team's, their own, plus shared ones), each with their own DM. */
export const listAgentRows = async (includeDeleted = false) => {
  const rows = await db().select().from(schema.agents).where(usable(schema.agents)).orderBy(schema.agents.createdAt);
  return Promise.all((includeDeleted ? rows : rows.filter((r) => !r.deleted)).map(withMyDm));
};

/** The agents the current user may change: their own, plus the team's for an admin. */
export const listOwnAgentRows = async () =>
  (await db().select().from(schema.agents).where(editable(schema.agents)).orderBy(schema.agents.createdAt)).filter((r) => !r.deleted);

/** The team's agents (the workspace's starter team). */
export const listTeamAgentRows = async () =>
  (await db().select().from(schema.agents).where(inWs(schema.agents, eq(schema.agents.ownerUserId, TEAM_OWNER), eq(schema.agents.deleted, false))).orderBy(schema.agents.createdAt));

/**
 * Agents for resolving @mentions: the team's first (a personal agent can't take a team handle), then
 * the current user's own, then shared ones, so `@scout` means the team's Scout and `@chief` your own Chief.
 */
export const mentionableAgents = async () => {
  const rows = (await listAgentRows()).filter((r) => !r.archived || r.ownerUserId === me());
  const rank = (r: AgentRow) => (isTeam(r) ? 0 : r.ownerUserId === me() ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b)).map((r) => ({ id: r.id, slug: r.slug }));
};

/** The current person's own Chief of Staff (their Home is its DM). A shared team Chief only before it's split. */
export const defaultAgentRow = async () => {
  const rows = await db()
    .select()
    .from(schema.agents)
    .where(inWs(schema.agents, eq(schema.agents.isDefault, true), eq(schema.agents.deleted, false), sql`${schema.agents.ownerUserId} in (${me()}, ${TEAM_OWNER})`));
  const row = rows.find((r) => r.ownerUserId === me() && !r.archived) ?? rows.find((r) => !r.archived) ?? rows[0];
  return row ? withMyDm(row) : null;
};

/** Fleet status, first match wins (§9). The server is online by definition. */
export const agentSummaries = async (): Promise<AgentSummary[]> => {
  const d = db();
  const rows = await listAgentRows();
  // Waiting on me: approvals and secret requests are the initiator's to answer.
  const pendingApprovals = await d
    .select({ agentId: schema.approvals.askingAgentId, n: sql<number>`count(*)::int` })
    .from(schema.approvals)
    .where(inWs(schema.approvals, eq(schema.approvals.status, "pending"), eq(schema.approvals.initiatorUserId, me())))
    .groupBy(schema.approvals.askingAgentId);
  const pendingSecrets = await d
    .select({ agentId: schema.secretRequests.agentId, n: sql<number>`count(*)::int` })
    .from(schema.secretRequests)
    .where(inWs(schema.secretRequests, eq(schema.secretRequests.status, "pending"), eq(schema.secretRequests.initiatorUserId, me())))
    .groupBy(schema.secretRequests.agentId);
  const active = await d
    .select({ agentId: schema.runs.agentId })
    .from(schema.runs)
    .where(inWs(schema.runs, inArray(schema.runs.status, ["queued", "running", "waiting_approval", "waiting_children"]), eq(schema.runs.initiatorUserId, me())));
  const recent = await d
    .select({ agentId: schema.runs.agentId })
    .from(schema.runs)
    .where(inWs(schema.runs, eq(schema.runs.status, "completed"), eq(schema.runs.initiatorUserId, me()), gt(schema.runs.endedAt, new Date(Date.now() - 10 * 60_000))));
  const budget = await d
    .select({ agentId: schema.routines.agentId })
    .from(schema.routines)
    .where(mine(schema.routines, eq(schema.routines.paused, true), eq(schema.routines.pausedReason, "budget")));
  const dms = new Map<string, string>();
  for (const r of rows) dms.set(r.id, await dmChannelFor(r));
  const unreadSet = await unreadChannels([...dms.values()]);
  const owners = await namesOf(rows.filter((r) => r.ownerUserId !== me() && !isTeam(r)).map((r) => r.ownerUserId));
  const sharedIds = new Set(
    (await d.select({ id: schema.agentAccess.agentId }).from(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.grantedByUserId, me())))).map((x) => x.id),
  );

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
      dmChannelId: dms.get(r.id)!,
      status,
      waitingCount: w,
      unread: unreadSet.has(dms.get(r.id)!),
      access: canEdit(r) ? ("owner" as const) : ("use" as const),
      ownerName: r.ownerUserId === me() || isTeam(r) ? null : owners.get(r.ownerUserId) ?? null,
      ownerUserId: r.ownerUserId === me() || isTeam(r) ? null : r.ownerUserId,
      shared: r.ownerUserId === me() && sharedIds.has(r.id),
      team: isTeam(r),
    };
  });
};

export const publishAgent = async (id: string) => {
  const s = (await agentSummaries()).find((a) => a.id === id);
  if (s) bus.publish({ type: "agent.updated", agent: s });
};

/** Channels whose newest post by someone else (an agent, or another person) is after my read cursor. */
export const unreadChannels = async (channelIds: string[]) => {
  if (channelIds.length === 0) return new Set<string>();
  const d = db();
  const marks = await readMarkers(channelIds);
  const latest = await d
    .select({ channelId: schema.posts.channelId, max: sql<string>`max(${schema.posts.id})` })
    .from(schema.posts)
    // Anything I didn't write myself: agents' posts, and other people's in a shared channel.
    .where(inWs(schema.posts, inArray(schema.posts.channelId, channelIds), sql`(${schema.posts.kind} <> 'user' or ${schema.posts.authorUserId} <> ${me()})`))
    .groupBy(schema.posts.channelId);
  const out = new Set<string>();
  for (const l of latest) {
    const seen = marks.get(l.channelId) ?? null;
    if (l.max && (!seen || l.max > seen)) out.add(l.channelId);
  }
  return out;
};

/**
 * A handle nobody on the team and none of my agents has: a personal agent can't shadow a team agent,
 * and no agent takes a person's @handle.
 */
const uniqueSlug = async (base: string) => {
  const rows = await db()
    .select({ slug: schema.agents.slug })
    .from(schema.agents)
    .where(inWs(schema.agents, sql`${schema.agents.ownerUserId} in (${me()}, ${TEAM_OWNER})`));
  const taken = new Set([...rows.map((r) => r.slug), ...(await listPeople()).map((p) => p.handle)]);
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
    // Every connector and MCP server, including ones added later; each call still asks per its effect.
    toolScope: { builtins: [...BUILTIN_TOOLS], packages: [], mcpServers: [], skills: null, allConnectors: true, allMcpServers: true },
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
  /** Owned by the workspace's team (the seed). The creator gets the DM. */
  team?: boolean;
}): Promise<Agent> => {
  const d = db();
  const starter = starterById(input.starter);
  const id = newId("agt");
  const slug = await uniqueSlug(input.slug ?? slugify(input.name));
  const dmId = newId("chn");

  // Starters reach each other (§2.4).
  let canHandTo: string[] = [];
  if (starter) {
    const others = (input.team ? await listTeamAgentRows() : await listOwnAgentRows()).filter((a) => a.starter && !a.archived);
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
      ...(input.team ? { ownerUserId: TEAM_OWNER } : {}),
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
        const other = await tx.select().from(schema.agents).where(inWs(schema.agents, eq(schema.agents.id, otherId)));
        const o = other[0];
        if (!o) continue;
        const [cv] = await tx
          .select()
          .from(schema.agentConfigVersions)
          .where(inWs(schema.agentConfigVersions, eq(schema.agentConfigVersions.agentId, otherId), eq(schema.agentConfigVersions.version, o.configVersion)));
        if (!cv || cv.config.canHandTo.includes(id)) continue;
        const next = { ...cv.config, canHandTo: [...cv.config.canHandTo, id] };
        await tx.insert(schema.agentConfigVersions).values({ ...tenant(), agentId: otherId, version: o.configVersion + 1, config: next });
        await tx.update(schema.agents).set({ configVersion: o.configVersion + 1, updatedAt: new Date() }).where(inWs(schema.agents, eq(schema.agents.id, otherId)));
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
  const row = await getOwnAgentRow(id);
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
      .where(editable(schema.agents, eq(schema.agents.id, id)));
    if (meta.name !== undefined && !row.isDefault) {
      await tx.update(schema.channels).set({ title: meta.name }).where(mine(schema.channels, eq(schema.channels.id, row.dmChannelId)));
    }
  });
  // A new role gets a fresh one-line summary for the relevance check (off the request path).
  if (patch.role !== undefined && patch.role !== current.role && patch.role) void summariseRole(id, patch.role);
  if (patch.autonomyCeiling !== undefined && patch.autonomyCeiling !== current.autonomyCeiling) {
    await appendLedger({ kind: "agent", summary: `${row.name}: autonomy ceiling set to ${patch.autonomyCeiling ?? "global"}`, actor: "user", ref: { type: "agent", id } });
  }
  await publishAgent(id);
  return getAgent(id);
};

export const recentlyDoneRuns = async (agentId: string) =>
  db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.agentId, agentId))).orderBy(desc(schema.runs.startedAt)).limit(20);

// ---------- Sharing (accounts phase 2; "use" only, §13) ----------

export const getSharing = async (agentId: string): Promise<AgentSharing> => {
  const rows = await db().select().from(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.agentId, agentId)));
  return { workspace: rows.some((r) => r.principalType === "org"), userIds: rows.filter((r) => r.principalType === "user").map((r) => r.principalId) };
};

/** Replaces who an agent is shared with. The caller has checked that the current user owns it. */
export const setSharing = async (row: AgentRow, next: AgentSharing) => {
  const before = await getSharing(row.id);
  const userIds = [...new Set(next.userIds)].filter((u) => u !== row.ownerUserId);
  await db().transaction(async (tx) => {
    await tx.delete(schema.agentAccess).where(inWs(schema.agentAccess, eq(schema.agentAccess.agentId, row.id)));
    const rows = [
      ...(next.workspace ? [{ principalType: "org" as const, principalId: row.orgId }] : []),
      ...userIds.map((u) => ({ principalType: "user" as const, principalId: u })),
    ];
    if (rows.length) await tx.insert(schema.agentAccess).values(rows.map((r) => ({ ...tenant(), agentId: row.id, level: "use" as const, grantedByUserId: me(), ...r })));
  });
  const after = { workspace: next.workspace, userIds };
  const changed = before.workspace !== after.workspace || before.userIds.sort().join() !== [...userIds].sort().join();
  if (changed) {
    const who = after.workspace ? "everyone in the workspace" : userIds.length ? `${userIds.length} ${userIds.length === 1 ? "person" : "people"}` : "nobody";
    await appendLedger({ kind: "agent", summary: `${row.name} is shared with ${who} (use only)`, actor: "user", ref: { type: "agent", id: row.id }, data: after });
  }
  return after;
};
