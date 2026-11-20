// Daily heartbeat per agent. Once a day, in the owner's local morning and outside quiet hours, the host
// checks the agent's routines, docs, connector keys and follow-ups in plain code. Nothing to report
// means no model call (the same rule as event watches); the same findings as a recent wake don't wake
// it again for a week. Otherwise the agent is woken in its DM with a short host-written digest, and
// posts one message there or fixes what it can within its normal approval rules.
import { createHash } from "node:crypto";
import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { ConnectorManifest, EventActor } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, mine, ours, TEAM_OWNER, tenant } from "../db/scope";
import { teamKeeper } from "./accounts";
import { asSystem, withActor } from "../lib/tenant";
import { inQuietHours, localDay, localMinutes } from "../lib/schedule";
import { configAt, dmChannelFor, getOwnAgentRow } from "./agents";
import { OAUTH_SUFFIX } from "./connectorOAuth";
import { startAgentWork } from "./dispatch";
import { overdueLoops } from "./openLoops";
import { getSettings } from "./settings";
import { COMPOSIO_KEY_NAME, sharedComposioOn } from "./sharedComposio";
import { connectorIds } from "./toolReach";

/** The local morning window, as [from, to) hours. Checked hourly, so a quiet-hours morning still gets one. */
export const MORNING = [8, 12] as const;
export const STALE_DOC_DAYS = 30;
const REPEAT_AFTER_MS = 7 * 24 * 3600_000;

/** `tainted`: the text came from a tainted run (an open loop), so the run it wakes is tainted too. */
export type Finding = { key: string; text: string; tainted?: boolean };

/** Agents whose heartbeat is due now: their owner's local morning, outside quiet hours, not on vacation. */
export const dueHeartbeats = async (now = new Date()): Promise<{ agentId: string; day: string; actor: EventActor }[]> => {
  const agents = await asSystem(() =>
    db().select().from(schema.agents).where(and(eq(schema.agents.archived, false), eq(schema.agents.deleted, false))),
  );
  const out: { agentId: string; day: string; actor: EventActor }[] = [];
  const owners = new Map<string, typeof agents>();
  for (const a of agents) owners.set(`${a.orgId}\u0000${a.ownerUserId}`, [...(owners.get(`${a.orgId}\u0000${a.ownerUserId}`) ?? []), a]);
  for (const list of owners.values()) {
    const { orgId, ownerUserId: owner } = list[0]!;
    // The team's agents check in as the team's keeper (an admin), in the keeper's morning.
    const keeper = owner === TEAM_OWNER ? await teamKeeper(orgId) : { orgId, userId: owner, role: "member" as const };
    const ownerUserId = keeper.userId;
    await withActor(keeper, async () => {
      const s = await getSettings();
      const hour = Math.floor(localMinutes(now, s.timezone) / 60);
      if (s.vacation || hour < MORNING[0] || hour >= MORNING[1] || inQuietHours(now, s.timezone, s.quietHours)) return;
      const day = localDay(now, s.timezone);
      for (const a of list) {
        const config = await configAt(a.id, a.configVersion);
        if (config?.heartbeat === false) continue;
        out.push({ agentId: a.id, day, actor: { orgId, initiatorUserId: ownerUserId } });
      }
    });
  }
  return out;
};

/** Secret names a credential needs before the bridge can use it. */
const neededSecrets = (c: ConnectorManifest["credentials"][number]): string[][] => {
  if (c.attach.type !== "oauth") return [[c.name]];
  if (c.attach.grant === "client_credentials") return [[c.attach.clientIdSecret, c.attach.clientSecretSecret].filter((x): x is string => !!x)];
  // OAuth sign-in: a sign-in, or (older) a pasted token under the credential's own name.
  return [[`${c.name}${OAUTH_SUFFIX}`], [c.name]];
};

/** What needs the agent's attention, in host code only. Runs as the agent's owner. */
export const heartbeatFindings = async (agentId: string, now = new Date()): Promise<Finding[]> => {
  const agent = await getOwnAgentRow(agentId);
  if (!agent || agent.archived || agent.deleted) return [];
  const config = await configAt(agent.id, agent.configVersion);
  const d = db();
  const out: Finding[] = [];

  // Routines: failures in a row, empty reports in a row, caps hit, lost access.
  const routines = await d.select().from(schema.routines).where(mine(schema.routines, eq(schema.routines.agentId, agentId), eq(schema.routines.deleted, false)));
  for (const r of routines) {
    if (r.failStreak >= 2) out.push({ key: `routine-failing:${r.id}`, text: `Routine "${r.name}" has failed its last ${r.failStreak} runs.` });
    else if (r.emptyStreak >= 3) out.push({ key: `routine-empty:${r.id}`, text: `Routine "${r.name}" has come back empty its last ${r.emptyStreak} runs.` });
    if (r.paused && r.pausedReason === "budget") out.push({ key: `routine-cap:${r.id}`, text: `Routine "${r.name}" hit its daily cap and is paused until tomorrow.` });
    if (r.paused && r.pausedReason === "no_access") out.push({ key: `routine-access:${r.id}`, text: `Routine "${r.name}" is paused: its owner can no longer use this agent.` });
  }

  // Docs it owns that nobody has touched in 30 days.
  const stale = await d
    .select()
    .from(schema.docs)
    .where(ours(schema.docs, eq(schema.docs.ownerAgentId, agentId), isNull(schema.docs.deletedAt), lt(schema.docs.updatedAt, new Date(now.getTime() - STALE_DOC_DAYS * 86_400_000))));
  for (const doc of stale) {
    const days = Math.floor((now.getTime() - doc.updatedAt.getTime()) / 86_400_000);
    out.push({ key: `doc-stale:${doc.id}`, text: `Doc "${doc.title}" hasn't been updated in ${days} days.` });
  }

  // Connectors in its scope: keys never set, or rejected by the service and still waiting for a new one.
  const pkgIds = config ? await connectorIds(config.toolScope) : [];
  if (pkgIds.length) {
    const pkgs = await d.select().from(schema.connectorPackages).where(inWs(schema.connectorPackages, inArray(schema.connectorPackages.id, pkgIds), eq(schema.connectorPackages.status, "active")));
    const have = new Set((await d.select({ name: schema.secrets.name }).from(schema.secrets).where(mine(schema.secrets))).map((s) => s.name));
    for (const p of pkgs) {
      if (!p.activeHash) continue;
      const [v] = await d.select().from(schema.connectorVersions).where(inWs(schema.connectorVersions, eq(schema.connectorVersions.packageId, p.id), eq(schema.connectorVersions.hash, p.activeHash)));
      const missing = (v?.manifest.credentials ?? [])
        .filter((c) => !(sharedComposioOn() && p.builtin && c.name === COMPOSIO_KEY_NAME))
        .filter((c) => !neededSecrets(c).some((names) => names.length > 0 && names.every((n) => have.has(n))))
        .map((c) => c.name);
      if (missing.length) out.push({ key: `connector-missing:${p.id}:${missing.join(",")}`, text: `Connector "${v?.manifest.title ?? p.name}" is missing ${missing.length === 1 ? "a key" : "keys"}: ${missing.join(", ")}.` });
    }
  }
  const rejected = await d
    .select()
    .from(schema.secretRequests)
    .where(inWs(schema.secretRequests, eq(schema.secretRequests.agentId, agentId), eq(schema.secretRequests.status, "pending"), eq(schema.secretRequests.replace, true), eq(schema.secretRequests.initiatorUserId, agent.ownerUserId)));
  for (const name of new Set(rejected.map((r) => r.name))) out.push({ key: `key-rejected:${name}`, text: `The key ${name} was rejected and still needs a new value.` });

  // Follow-ups it promised that are overdue.
  for (const w of await overdueLoops(agentId, now)) out.push({ key: `loop-overdue:${w.id}`, text: `Follow-up overdue: ${w.description}.`, tainted: w.tainted });
  return out;
};

export const heartbeatDigest = (agentName: string, findings: Finding[]) =>
  [
    `Daily check for ${agentName}. ${findings.length === 1 ? "One thing needs" : `${findings.length} things need`} attention:`,
    findings.map((f) => `- ${f.text}`).join("\n"),
    "Fix what you can within your normal approval rules. Then post one short message here for the user: what you fixed, and what needs them. Don't repeat this list word for word.",
  ].join("\n\n");

const hashOf = (findings: Finding[]) => createHash("sha256").update(findings.map((f) => f.key).sort().join("\n")).digest("hex");

/** One heartbeat. "quiet": nothing found (no model call). "same": same findings as a wake this week. */
export const runHeartbeat = async (agentId: string, day: string, now = new Date()): Promise<{ status: "quiet" | "same" | "woke"; findings: number }> => {
  const findings = await heartbeatFindings(agentId, now);
  if (!findings.length) return { status: "quiet", findings: 0 };
  const digestHash = hashOf(findings);
  const [last] = await db().select().from(schema.agentHeartbeats).where(inWs(schema.agentHeartbeats, eq(schema.agentHeartbeats.agentId, agentId), gt(schema.agentHeartbeats.wokeAt, new Date(now.getTime() - REPEAT_AFTER_MS))));
  if (last?.digestHash === digestHash) return { status: "same", findings: findings.length };
  const agent = (await getOwnAgentRow(agentId))!;
  await db()
    .insert(schema.agentHeartbeats)
    .values({ ...tenant(), agentId, day, digestHash, wokeAt: now })
    .onConflictDoUpdate({ target: schema.agentHeartbeats.agentId, set: { day, digestHash, wokeAt: now } });
  await startAgentWork({
    agentId,
    channelId: await dmChannelFor(agent),
    text: heartbeatDigest(agent.name, findings),
    postId: null,
    from: "system",
    fromAgentId: null,
    tainted: findings.some((f) => f.tainted),
    hops: 0,
    origin: "heartbeat",
    eventId: `heartbeat-${agentId}-${day}`,
  });
  return { status: "woke", findings: findings.length };
};
