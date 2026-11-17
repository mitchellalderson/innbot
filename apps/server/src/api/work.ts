import { Hono } from "hono";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { AnswerApprovalBody, AnswerOutboxBody, AnswerSecretBody, EV, SetSecretBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, tenant } from "../db/scope";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { eventActor, me } from "../lib/tenant";
import { inputHash } from "../lib/approvals";
import { CHILD_ANSWERED, send } from "../inngest/client";
import { childIsAsking } from "../inngest/tools/ask";
import { ACTIVE_RUN, publishChannel, updatePost } from "../services/channels";
import { startAgentWork } from "../services/dispatch";
import { toApproval, toOutbox, toRun, toSecretRequest, toToolCall } from "../services/map";
import { cancelInngestRun, finishRun, getConversation, getRunRow } from "../services/runs";
import { deleteSecret, isReservedSecretName, listSecrets, setSecret } from "../services/secrets";
import { publishAgent } from "../services/agents";
import { listGrants, revokeGrant } from "../services/grants";
import { bad, body, conflict, notFound } from "./http";

/** A run, if the current user started it. */
const getMyRun = async (id: string) => {
  const run = await getRunRow(id);
  return run && run.initiatorUserId === me() ? run : null;
};

/** Stops a run and everything under it (§2.5: cancelling a run cancels its children). */
const stopTree = async (runId: string) => {
  const run = await getMyRun(runId);
  if (!run) return;
  const kids = await db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.parentRunId, runId), inArray(schema.runs.status, ACTIVE_RUN), eq(schema.runs.initiatorUserId, me())));
  for (const k of kids) await stopTree(k.id);
  if (ACTIVE_RUN.includes(run.status)) {
    await finishRun(run.id, "stopped");
    // Cancel the Inngest run itself now; the stop event (thread.stop) and the check before every
    // model call are backups.
    await cancelInngestRun(run.inngestRunId);
    await send({ name: EV.runStop, data: { runId: run.id, conversationId: run.conversationId } });
    // Pending approvals of a stopped run are closed.
    const open = await db().update(schema.approvals).set({ status: "expired" }).where(inWs(schema.approvals, eq(schema.approvals.runId, run.id), eq(schema.approvals.status, "pending"))).returning();
    for (const a of open) bus.publish({ type: "approval.updated", approval: toApproval(a) });
  }
};

const closeNeedsYou = async (postIds: (string | null)[]) => {
  for (const id of postIds) if (id) await updatePost(id, { needsYou: false });
};

export const workApi = new Hono()
  .get("/runs/:id", async (c) => {
    const run = await getMyRun(c.req.param("id"));
    if (!run) throw notFound("Run");
    const calls = await db().select().from(schema.toolCalls).where(inWs(schema.toolCalls, eq(schema.toolCalls.runId, run.id))).orderBy(schema.toolCalls.startedAt);
    const children = await db().select().from(schema.runs).where(inWs(schema.runs, eq(schema.runs.parentRunId, run.id), eq(schema.runs.initiatorUserId, me())));
    return c.json({ run: toRun(run), toolCalls: calls.map(toToolCall), children: children.map(toRun) });
  })
  .post("/runs/:id/stop", async (c) => {
    const run = await getMyRun(c.req.param("id"));
    if (!run) throw notFound("Run");
    await stopTree(run.id);
    return c.json({ ok: true });
  })
  .post("/runs/:id/message", async (c) => {
    const b = await body(c, z.object({ text: z.string().min(1) }));
    const run = await getMyRun(c.req.param("id"));
    if (!run) throw notFound("Run");
    const conv = await getConversation(run.conversationId);
    if (!conv) throw notFound("Conversation");
    // A finished sub-agent has no one to report to: its answer would go nowhere.
    if (run.parentRunId && !ACTIVE_RUN.includes(run.status)) throw conflict("This sub-agent has finished.");
    // The user can message a running sub-agent; it reads it at its next step. Its reach stays narrowed.
    await startAgentWork({
      agentId: run.agentId,
      channelId: run.channelId,
      conversationId: conv.id,
      text: b.text,
      postId: null,
      from: "user",
      fromAgentId: null,
      tainted: false,
      hops: 0,
      eventId: `runmsg-${newId("m")}`,
    });
    return c.json({ ok: true });
  })
  .post("/runs/:id/answer", async (c) => {
    // A child with an open question (ask_parent) gets the answer; otherwise it's a message to it.
    const b = await body(c, z.object({ text: z.string().min(1).max(8000) }));
    const run = await getMyRun(c.req.param("id"));
    if (!run) throw notFound("Run");
    if (ACTIVE_RUN.includes(run.status) && (await childIsAsking(run.id, run.parentRunId))) {
      await send({ name: CHILD_ANSWERED, data: { actor: eventActor(), runId: run.id, text: b.text } });
      return c.json({ ok: true });
    }
    if (run.parentRunId && !ACTIVE_RUN.includes(run.status)) throw conflict("This sub-agent has finished.");
    await startAgentWork({ agentId: run.agentId, channelId: run.channelId, conversationId: run.conversationId, text: b.text, postId: null, from: "user", fromAgentId: null, tainted: false, hops: 0, eventId: `answer-${newId("m")}` });
    return c.json({ ok: true });
  })
  .post("/approvals/:id", async (c) => {
    const b = await body(c, AnswerApprovalBody);
    const [a] = await db().select().from(schema.approvals).where(inWs(schema.approvals, eq(schema.approvals.id, c.req.param("id")), eq(schema.approvals.initiatorUserId, me())));
    if (!a) throw notFound("Approval");
    if (a.status !== "pending") {
      if (a.status === "queued") throw conflict("This write is in the outbox now. Answer it there.");
      return c.json(toApproval(a));
    }
    const scope = b.scope ?? "once";
    if (b.decision === "approve" && !a.allowedScopes.includes(scope)) throw bad(`"${scope}" isn't offered for this request.`);
    const [row] = await db()
      .update(schema.approvals)
      .set({ status: b.decision === "approve" ? "approved" : "denied", answeredScope: b.decision === "approve" ? scope : null })
      .where(inWs(schema.approvals, eq(schema.approvals.id, a.id), eq(schema.approvals.status, "pending")))
      .returning();
    if (!row) return c.json(toApproval(a));
    if (b.decision === "approve" && scope !== "once") {
      // A learned "Always allow this" covers the target (any input); other grants one exact input.
      const learned = scope === "always" && a.suggestAlways && !!a.target && a.effect === "write" && !a.taintNote;
      await db().insert(schema.grants).values({
        ...tenant(),
        grantedByUserId: me(),
        id: newId("grt"),
        scope,
        scopeRef: scope === "run" ? a.runId : scope === "conversation" ? a.conversationId : null,
        agentId: a.askingAgentId,
        tool: a.tool,
        account: a.account,
        host: a.host,
        inputHash: inputHash(a.input),
        target: learned ? a.target : null,
      });
      await appendLedger({ kind: "grant", summary: `Allowed ${a.tool} for this ${scope === "always" ? "agent, always" : scope}`, actor: "user", ref: { type: "approval", id: a.id }, data: { tool: a.tool, scope, account: a.account, host: a.host } });
    }
    await appendLedger({
      kind: "approval",
      summary: `${b.decision === "approve" ? "Approved" : "Denied"}: ${a.askingLabel} · ${a.tool} · ${a.summary}`,
      actor: "user",
      ref: { type: "approval", id: a.id },
      data: { scope: b.decision === "approve" ? scope : null, note: b.note ?? null },
    });
    await send({ name: EV.approvalAnswered, data: { actor: eventActor(), approvalId: a.id, decision: b.decision, scope, note: b.note ?? null } });
    // Answering either the card or the Home pointer closes both.
    await closeNeedsYou([a.postId, a.homePointerPostId]);
    bus.publish({ type: "approval.updated", approval: toApproval(row) });
    void publishAgent(a.askingAgentId);
    void publishChannel(a.channelId);
    return c.json(toApproval(row));
  })
  .post("/outbox/:id", async (c) => {
    const b = await body(c, AnswerOutboxBody);
    const [o] = await db().select().from(schema.outbox).where(inWs(schema.outbox, eq(schema.outbox.id, c.req.param("id")), eq(schema.outbox.initiatorUserId, me())));
    if (!o) throw notFound("Outbox item");
    if (o.status !== "queued" && o.status !== "stale") throw conflict("Already answered.");
    if (o.status === "stale" && b.decision !== "discard") throw bad("This item is out of date. You can only discard it.");
    if (o.expiresAt < new Date() && b.decision === "approve") throw bad("This item has expired.");
    const status = b.decision === "approve" ? "approved" : "rejected";
    const [row] = await db()
      .update(schema.outbox)
      .set({ status, note: b.note ?? (b.decision === "discard" ? "Discarded" : null), ...(b.editedInput !== undefined ? { input: b.editedInput as object } : {}) })
      .where(inWs(schema.outbox, eq(schema.outbox.id, o.id), eq(schema.outbox.status, o.status)))
      .returning();
    if (!row) throw conflict("Already answered.");
    await appendLedger({ kind: "approval", summary: `Outbox ${b.decision}: ${o.summary}`, actor: "user", ref: { type: "outbox", id: o.id }, data: { edited: b.editedInput !== undefined, note: b.note ?? null } });
    // Approving later runs it exactly once (idempotent on the outbox id).
    if (b.decision === "approve") await send({ name: EV.outboxApproved, data: { outboxId: o.id, input: b.editedInput ?? o.input }, id: `outbox-${o.id}` });
    bus.publish({ type: "outbox.updated", item: toOutbox(row) });
    return c.json(toOutbox(row));
  })
  .post("/secret-requests/:id", async (c) => {
    const b = await body(c, AnswerSecretBody);
    const [r] = await db().select().from(schema.secretRequests).where(inWs(schema.secretRequests, eq(schema.secretRequests.id, c.req.param("id")), eq(schema.secretRequests.initiatorUserId, me())));
    if (!r) throw notFound("Secret request");
    if (r.status !== "pending") return c.json(toSecretRequest(r));
    let status: "set" | "skipped";
    if (b.skip || !b.value) status = "skipped";
    else {
      await setSecret(r.name, b.value);
      status = "set";
    }
    const [row] = await db().update(schema.secretRequests).set({ status }).where(inWs(schema.secretRequests, eq(schema.secretRequests.id, r.id))).returning();
    await send({ name: EV.secretAnswered, data: { requestId: r.id, status } });
    const posts = await db().select().from(schema.posts).where(inWs(schema.posts, eq(schema.posts.runId, r.runId), eq(schema.posts.needsYou, true)));
    await closeNeedsYou(posts.filter((p) => p.attachments.some((x) => x.type === "secret_request" && x.secretRequestId === r.id)).map((p) => p.id));
    bus.publish({ type: "secret_request.updated", request: toSecretRequest(row!) });
    void publishChannel(r.channelId);
    return c.json(toSecretRequest(row!));
  })
  .get("/grants", async (c) => c.json(await listGrants()))
  .post("/grants/:id/revoke", async (c) => {
    if (!(await revokeGrant(c.req.param("id")))) throw notFound("Grant");
    return c.json({ ok: true });
  })
  .get("/secrets", async (c) => c.json(await listSecrets()))
  .post("/secrets", async (c) => {
    const b = await body(c, SetSecretBody);
    if (isReservedSecretName(b.name)) throw bad("That name is kept for OAuth sign-ins. Sign in from the connector instead.");
    return c.json(await setSecret(b.name, b.value));
  })
  .delete("/secrets/:name", async (c) => c.json({ ok: await deleteSecret(c.req.param("name")) }));
