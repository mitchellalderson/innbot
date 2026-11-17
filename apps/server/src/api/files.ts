// Files: multipart upload, metadata, original bytes, and extracted text (docs/research/file-uploads.md).
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { EV, FILE_LIMITS } from "@innbot/shared";
import { fileStore } from "../lib/fileStore";
import { currentOrgId, currentUserId } from "../lib/currentUser";
import { send } from "../inngest/client";
import { createUpload, FileError, getFileRow, READ_SPAN, readText, toFileRef } from "../services/files";
import { bad, HttpError, notFound } from "./http";

const asHttp = (e: unknown) => (e instanceof FileError ? new HttpError(e.status, e.status === 413 ? "too_large" : e.status === 415 ? "unsupported" : e.status === 404 ? "not_found" : "bad_request", e.message) : e);

const tooLarge = `Too large. ${FILE_LIMITS.maxFileBytes / 1024 / 1024} MB max.`;

export const filesApi = new Hono()
  .post(
    "/files",
    // Multipart overhead on top of the file itself; the exact size is checked again after parsing.
    bodyLimit({ maxSize: FILE_LIMITS.maxFileBytes + 64 * 1024, onError: (c) => c.json({ error: { code: "too_large", message: tooLarge } }, 413) }),
    async (c) => {
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!form || !(file instanceof File)) throw bad("Send the file as multipart field \"file\".");
      const str = (v: unknown) => (typeof v === "string" && v ? v : null);
      try {
        const { row, needsExtraction } = await createUpload({
          bytes: new Uint8Array(await file.arrayBuffer()),
          name: file.name,
          ownerUserId: currentUserId(c),
          orgId: currentOrgId(c),
          channelId: str(form.channelId),
          conversationId: str(form.conversationId),
        });
        if (needsExtraction) await send({ name: EV.fileUploaded, data: { fileId: row.id }, id: `file-${row.id}` });
        return c.json({ file: toFileRef(row) });
      } catch (e) {
        throw asHttp(e);
      }
    },
  )
  .get("/files/:id", async (c) => {
    const row = await getFileRow(c.req.param("id"), currentUserId(c));
    if (!row) throw notFound("File");
    return c.json(toFileRef(row));
  })
  .get("/files/:id/content", async (c) => {
    const row = await getFileRow(c.req.param("id"), currentUserId(c));
    if (!row) throw notFound("File");
    const bytes = await fileStore().get(row.blobKey);
    if (!bytes) throw notFound("File");
    // Uploads are served back as data, never as a page: text as plain text, a sandbox CSP, no sniffing.
    const type = row.kind === "text" || row.kind === "sheet" ? (row.mime.startsWith("text/") ? `${row.mime}; charset=utf-8` : "text/plain; charset=utf-8") : row.mime;
    const inline = c.req.query("download") !== "1" && (row.kind === "image" || row.kind === "pdf" || row.kind === "text" || row.mime === "text/csv");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": type,
        "content-length": String(bytes.length),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
        "cache-control": "private, max-age=3600",
      },
    });
  })
  .get("/files/:id/text", async (c) => {
    const row = await getFileRow(c.req.param("id"), currentUserId(c));
    if (!row) throw notFound("File");
    const from = Number(c.req.query("from") ?? 0) || 0;
    const to = c.req.query("to") !== undefined ? Number(c.req.query("to")) || 0 : from + READ_SPAN;
    if (to < from) throw bad("to must be at least from.");
    return c.json(await readText(row, from, to));
  });
