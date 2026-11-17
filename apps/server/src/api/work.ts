import { Hono } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { AnswerApprovalBody, AnswerOutboxBody, AnswerSecretBody, EV, SetSecretBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { bus } from "../lib/bus";
import { newId } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { inputHash } from "../lib/approvals";
import { send } from "../inngest/client";
import { ACTIVE_RUN, publishChannel, updatePost } from "../services/channels";
import { startAgentWork } from "../services/dispatch";
import { toApproval, toOutbox, toRun, toSecretRequest, toToolCall } from "../services/map";
import { cancelInngestRun, finishRun, getConversation, getRunRow } from "../services/runs";
import { deleteSecret, listSecrets, setSecret } from "../services/secrets";
import { publishAgent } from "../services/agents";
import { bad, body, conflict, notFound } from "./http";

/** Stops a run and everything under it (§2.5: cancelling a run cancels its children). */
const stopTree = async (runId: string) => {
  const run = await getRunRow(runId);
  if (!run) return;
  const kids = await db().select().from(schema.runs).where(and(eq(schema.runs.parentRunId, runId), inArray(schema.runs.status, ACTIVE_RUN)));
  for (const k of kids) await stopTree(k.id);
  if (ACTIVE_RUN.includes(run.status)) {
    await finishRun(run.id, "stopped");
    // Cancel the Inngest run itself now; the stop event (thread.stop) and the check before every
    // model call are backups.
    await cancelInngestRun(run.inngestRunId);
    await send({ name: EV.runStop, data: { runId: run.id, conversationId: run.conversationId } });
    // Pending approvals of a stopped run are closed.
    const open = await db().update(schema.approvals).set({ status: "expired" }).where(and(eq(schema.approvals.runId, run.id), eq(schema.approvals.status, "pending"))).returning();
    for (const a of open) bus.publish({ type: "approval.updated", approval: toApproval(a) });
  }
};

const closeNeedsYou = async (postIds: (string | null)[]) => {
  for (const id of postIds) if (id) await updatePost(id, { needsYou: false });
};

export const workApi = new Hono()
  .get("/runs/:id", async (c) => {
    const run = await getRunRow(c.req.param("id"));
    if (!run) throw notFound("Run");
    const calls = await db().select().from(schema.toolCalls).where(eq(schema.toolCalls.runId, run.id)).orderBy(schema.toolCalls.startedAt);
    const children = await db().select().from(schema.runs).where(eq(schema.runs.parentRunId, run.id));
    return c.json({ run: toRun(run), toolCalls: calls.map(toToolCall), children: children.map(toRun) });
  })
  .post("/runs/:id/stop", async (c) => {
    const run = await getRunRow(c.req.param("id"));
    if (!run) throw notFound("Run");
    await stopTree(run.id);
    return c.json({ ok: true });
  })
  .post("/runs/:id/message", async (c) => {
    const b = await body(c, z.object({ text: z.string().min(1) }));
    const run = await getRunRow(c.req.param("id"));
    if (!run) throw notFound("Run");
    const conv = await getConversation(run.conversationId);
    if (!conv) throw notFound("Conversation");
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
    // Child questions arrive as messages to the child (stubbed: answered like a message).
    const b = await body(c, z.object({ text: z.string().min(1) }));
    const run = await getRunRow(c.req.param("id"));
    if (!run) throw notFound("Run");
    await startAgentWork({ agentId: run.agentId, channelId: run.channelId, conversationId: run.conversationId, text: `Answer from the user: ${b.text}`, postId: null, from: "user", fromAgentId: null, tainted: false, hops: 0, eventId: `answer-${newId("m")}` });
    return c.json({ ok: true });
  })
  .post("/approvals/:id", async (c) => {
    const b = await body(c, AnswerApprovalBody);
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, c.req.param("id")));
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
      .where(and(eq(schema.approvals.id, a.id), eq(schema.approvals.status, "pending")))
      .returning();
    if (!row) return c.json(toApproval(a));
    if (b.decision === "approve" && scope !== "once") {
      await db().insert(schema.grants).values({
        id: newId("grt"),
        scope,
        scopeRef: scope === "run" ? a.runId : scope === "conversation" ? a.conversationId : null,
        agentId: a.askingAgentId,
        tool: a.tool,
        account: a.account,
        host: a.host,
        inputHash: inputHash(a.input),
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
    await send({ name: EV.approvalAnswered, data: { approvalId: a.id, decision: b.decision, scope, note: b.note ?? null } });
    // Answering either the card or the Home pointer closes both.
    await closeNeedsYou([a.postId, a.homePointerPostId]);
    bus.publish({ type: "approval.updated", approval: toApproval(row) });
    void publishAgent(a.askingAgentId);
    void publishChannel(a.channelId);
    return c.json(toApproval(row));
  })
  .post("/outbox/:id", async (c) => {
    const b = await body(c, AnswerOutboxBody);
    const [o] = await db().select().from(schema.outbox).where(eq(schema.outbox.id, c.req.param("id")));
    if (!o) throw notFound("Outbox item");
    if (o.status !== "queued" && o.status !== "stale") throw conflict("Already answered.");
    if (o.status === "stale" && b.decision !== "discard") throw bad("This item is out of date. You can only discard it.");
    if (o.expiresAt < new Date() && b.decision === "approve") throw bad("This item has expired.");
    const status = b.decision === "approve" ? "approved" : "rejected";
    const [row] = await db()
      .update(schema.outbox)
      .set({ status, note: b.note ?? (b.decision === "discard" ? "Discarded" : null), ...(b.editedInput !== undefined ? { input: b.editedInput as object } : {}) })
      .where(eq(schema.outbox.id, o.id))
      .returning();
    await appendLedger({ kind: "approval", summary: `Outbox ${b.decision}: ${o.summary}`, actor: "user", ref: { type: "outbox", id: o.id }, data: { edited: b.editedInput !== undefined, note: b.note ?? null } });
    // Approving later runs it exactly once (idempotent on the outbox id).
    if (b.decision === "approve") await send({ name: EV.outboxApproved, data: { outboxId: o.id, input: b.editedInput ?? o.input }, id: `outbox-${o.id}` });
    bus.publish({ type: "outbox.updated", item: toOutbox(row!) });
    return c.json(toOutbox(row!));
  })
  .post("/secret-requests/:id", async (c) => {
    const b = await body(c, AnswerSecretBody);
    const [r] = await db().select().from(schema.secretRequests).where(eq(schema.secretRequests.id, c.req.param("id")));
    if (!r) throw notFound("Secret request");
    if (r.status !== "pending") return c.json(toSecretRequest(r));
    let status: "set" | "skipped";
    if (b.skip || !b.value) status = "skipped";
    else {
      await setSecret(r.name, b.value);
      status = "set";
    }
    const [row] = await db().update(schema.secretRequests).set({ status }).where(eq(schema.secretRequests.id, r.id)).returning();
    await send({ name: EV.secretAnswered, data: { requestId: r.id, status } });
    const posts = await db().select().from(schema.posts).where(and(eq(schema.posts.runId, r.runId), eq(schema.posts.needsYou, true)));
    await closeNeedsYou(posts.filter((p) => p.attachments.some((x) => x.type === "secret_request" && x.secretRequestId === r.id)).map((p) => p.id));
    bus.publish({ type: "secret_request.updated", request: toSecretRequest(row!) });
    void publishChannel(r.channelId);
    return c.json(toSecretRequest(row!));
  })
  .get("/secrets", async (c) => c.json(await listSecrets()))
  .post("/secrets", async (c) => {
    const b = await body(c, SetSecretBody);
    return c.json(await setSecret(b.name, b.value));
  })
  .delete("/secrets/:name", async (c) => c.json({ ok: await deleteSecret(c.req.param("name")) }));
