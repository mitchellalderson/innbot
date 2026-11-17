// Living docs: list, read, history, user edit, revert (spec: PLAN.md "Positioning brief", "Audience insights").
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { RevertDocBody, UpdateDocBody } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs } from "../db/scope";
import { deleteDoc, docDeleteImpact, docHistory, getDocRow, listDocRows, saveDoc, toDoc } from "../services/docs";
import { bad, body, notFound } from "./http";

const docOr404 = async (ref: string) => {
  const row = await getDocRow(ref);
  if (!row) throw notFound("Doc");
  return row;
};

export const docsApi = new Hono()
  .get("/docs", async (c) => c.json((await listDocRows()).map(toDoc)))
  .get("/docs/:id", async (c) => c.json(toDoc(await docOr404(c.req.param("id")))))
  .get("/docs/:id/history", async (c) => c.json(await docHistory((await docOr404(c.req.param("id"))).id)))
  .get("/docs/:id/delete-impact", async (c) => c.json(await docDeleteImpact(await docOr404(c.req.param("id")))))
  .delete("/docs/:id", async (c) => {
    await deleteDoc(await docOr404(c.req.param("id")));
    return c.json({ ok: true });
  })
  .put("/docs/:id", async (c) => {
    const doc = await docOr404(c.req.param("id"));
    const b = await body(c, UpdateDocBody);
    const text = b.body.trimEnd() + "\n";
    if (text === doc.body) return c.json(toDoc(doc));
    // The user's edit is verified by definition.
    const out = await saveDoc({ docId: doc.id, body: text, author: "user", note: b.note?.trim() || "Edited by you" });
    return c.json(out.doc);
  })
  .post("/docs/:id/revert", async (c) => {
    const doc = await docOr404(c.req.param("id"));
    const b = await body(c, RevertDocBody);
    const [v] = await db()
      .select()
      .from(schema.docVersions)
      .where(inWs(schema.docVersions, eq(schema.docVersions.docId, doc.id), eq(schema.docVersions.id, b.versionId)));
    if (!v) throw bad("That version is not part of this doc.");
    // Reverting keeps the target's verification: an unverified version stays unverified.
    const out = await saveDoc({ docId: doc.id, body: v.body, author: "user", note: `Reverted to version ${v.version}`, unverified: v.unverified });
    return c.json(out.doc);
  });
