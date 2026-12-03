// Training data export (services/training.ts). Rows hold the workspace's conversations, so only
// owners and admins read them.
import { Hono } from "hono";
import { isAdmin } from "../db/scope";
import { captureSummary, exportExamples, toJsonl, type CaptureKind } from "../services/training";
import { bad, HttpError } from "./http";

const KINDS: CaptureKind[] = ["agent_turn", "compaction", "one_shot"];

const adminOnly = () => {
  if (!isAdmin()) throw new HttpError(403, "forbidden", "Only workspace owners and admins can export training data.");
};

export const trainingApi = new Hono()
  .get("/training/summary", async (c) => {
    adminOnly();
    return c.json(await captureSummary());
  })
  /**
   * JSONL, one example per line. Query: kinds=agent_turn,one_shot · since=ISO date · collapse=1 ·
   * reasoning=1 · meta=1 · failed=1 (keep failed/stopped runs) · tainted=1 (keep untrusted runs).
   */
  .get("/training/export.jsonl", async (c) => {
    adminOnly();
    const q = c.req.query();
    const kinds = q.kinds ? q.kinds.split(",").map((k) => k.trim()) : undefined;
    if (kinds?.some((k) => !KINDS.includes(k as CaptureKind))) throw bad(`kinds must be among ${KINDS.join(", ")}.`);
    const since = q.since ? new Date(q.since) : undefined;
    if (since && Number.isNaN(since.getTime())) throw bad("since must be a date.");
    const on = (k: string) => q[k] === "1" || q[k] === "true";
    const rows = await exportExamples({
      kinds: kinds as CaptureKind[] | undefined,
      since,
      collapse: on("collapse"),
      includeFailed: on("failed"),
      includeTainted: on("tainted"),
    });
    const body = rows.map((r) => toJsonl(r, { reasoning: on("reasoning"), meta: on("meta") })).join("\n");
    return c.body(body ? `${body}\n` : "", 200, {
      "content-type": "application/x-ndjson",
      "content-disposition": `attachment; filename="innbot-training-${new Date().toISOString().slice(0, 10)}.jsonl"`,
    });
  });
