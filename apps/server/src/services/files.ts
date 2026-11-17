// Uploaded files (docs/research/file-uploads.md): metadata in Postgres, bytes in the FileStore.
import { eq, ilike, inArray, isNull } from "drizzle-orm";
import { FILE_LIMITS, type FileRef } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, tenant, visible } from "../db/scope";
import { me, ws } from "../lib/tenant";
import { fileStore, sha256Hex } from "../lib/fileStore";
import { userBlobKey } from "../lib/fileStore";
import { chunkText, extractText, humanSize, pdfPageCount, sniff, typeLabel } from "../lib/extract";
import { newId } from "../lib/ids";

type FileRow = typeof schema.files.$inferSelect;

/** The store key of a new upload: per workspace and user, so the same bytes from two users are two objects. Older rows keep their stored blobKey. */
const orgBlobKey = (sha: string) => userBlobKey(ws(), me(), sha);

/** Native PDFs: at most this size and page count; larger ones are read through the file tools. */
export const NATIVE_PDF = { maxBytes: 10 * 1024 * 1024, maxPages: 100 } as const;
/** Images sent natively are downscaled to this long edge and at most this size. */
export const NATIVE_IMAGE = { longEdge: 1568, maxBytes: 5 * 1024 * 1024 } as const;
/** About this many characters per file_read call. */
export const READ_SPAN = 20_000;

export class FileError extends Error {
  constructor(public status: 400 | 404 | 413 | 415, message: string) {
    super(message);
  }
}

export const toFileRef = (r: FileRow): FileRef => ({
  id: r.id,
  name: r.name,
  mime: r.mime,
  size: r.size,
  kind: r.kind,
  status: r.status,
  error: r.error,
  pages: r.pages,
  textChars: r.textChars,
  origin: r.origin,
  trusted: r.trusted,
  createdAt: r.createdAt.toISOString(),
});

/**
 * A file, if `ownerUserId` owns it. Someone else's file reads as missing (no hint that it exists).
 * `null` is a system read (extraction, the model adapter) and skips the owner check.
 */
export const getFileRow = async (id: string, ownerUserId: string | null) => {
  const [row] = await db()
    .select()
    .from(schema.files)
    .where(inWs(schema.files, eq(schema.files.id, id), isNull(schema.files.deletedAt), ownerUserId === null ? undefined : eq(schema.files.ownerUserId, ownerUserId)));
  return row ?? null;
};

/**
 * A file the current person may open (accounts §6): theirs, or posted in a channel they can see.
 * Posting a file in a shared channel shares it with that channel's people, now and later.
 */
export const readableFileRow = async (id: string) => {
  const own = await getFileRow(id, me());
  if (own) return own;
  const uses = await db().select({ channelId: schema.fileUses.channelId }).from(schema.fileUses).where(inWs(schema.fileUses, eq(schema.fileUses.fileId, id)));
  if (!uses.length) return null;
  const seen = await db().select({ id: schema.channels.id }).from(schema.channels).where(visible(schema.channels, inArray(schema.channels.id, uses.map((u) => u.channelId))));
  return seen.length ? getFileRow(id, null) : null;
};

/** Whether a sent file goes to the model natively (image parts, PDF parts). */
export const isNative = (f: Pick<FileRow, "kind" | "size" | "pages" | "meta">) =>
  (f.kind === "image" && !!f.meta.nativeKey) || (f.kind === "pdf" && f.size <= NATIVE_PDF.maxBytes && f.pages !== null && f.pages <= NATIVE_PDF.maxPages);

/** The model-sized copy of an image: long edge 1568px, 5 MB at most. */
const downscale = async (bytes: Uint8Array, mime: string) => {
  const sharp = (await import("sharp")).default;
  const img = sharp(bytes, { animated: false });
  const { width = 0, height = 0 } = await img.metadata();
  const big = Math.max(width, height) > NATIVE_IMAGE.longEdge;
  let out: Buffer;
  let outMime = mime;
  if (!big && bytes.length <= NATIVE_IMAGE.maxBytes && mime !== "image/gif") out = Buffer.from(bytes);
  else {
    const resized = img.resize({ width: NATIVE_IMAGE.longEdge, height: NATIVE_IMAGE.longEdge, fit: "inside", withoutEnlargement: true });
    out = mime === "image/jpeg" ? await resized.jpeg({ quality: 85 }).toBuffer() : await resized.png().toBuffer();
    outMime = mime === "image/jpeg" ? "image/jpeg" : "image/png";
    if (out.length > NATIVE_IMAGE.maxBytes) {
      out = await sharp(out).jpeg({ quality: 75 }).toBuffer();
      outMime = "image/jpeg";
    }
  }
  return { out, outMime, width, height };
};

/**
 * Stores an upload. Sniffs the type from the bytes, enforces limits, and returns the ref: `ready`
 * for images and plain text (handled here), `processing` for the rest (an extraction function runs).
 */
/** The file belongs to the current user in the current workspace. */
export const createUpload = async (p: { bytes: Uint8Array; name: string; channelId?: string | null; conversationId?: string | null }) => {
  if (p.bytes.length === 0) throw new FileError(400, "This file is empty.");
  if (p.bytes.length > FILE_LIMITS.maxFileBytes) throw new FileError(413, `Too large. ${FILE_LIMITS.maxFileBytes / 1024 / 1024} MB max.`);
  const name = p.name.replace(/[\u0000-\u001f/\\]/g, "_").trim().slice(0, 200) || "file";
  const s = await sniff(p.bytes, name);
  if (!s.ok) throw new FileError(415, s.message);

  const sha = sha256Hex(p.bytes);
  const blobKey = orgBlobKey(sha);
  const store = fileStore();
  await store.put(blobKey, p.bytes, s.mime);

  const id = newId("f");
  let status: FileRow["status"] = "processing";
  let pages: number | null = null;
  let meta: FileRow["meta"] = {};
  let textKey: string | null = null;
  let textChars: number | null = null;

  if (s.kind === "image") {
    const img = await downscale(p.bytes, s.mime).catch(() => null);
    if (!img) throw new FileError(415, "This image couldn't be read.");
    const nativeKey = `${blobKey}.native`;
    await store.put(nativeKey, img.out, img.outMime);
    meta = { width: img.width, height: img.height, nativeKey, nativeMime: img.outMime };
    status = "ready";
  } else if (s.kind === "pdf") {
    // Pages now (cheap), so a message sent before extraction ends can still go natively.
    pages = await pdfPageCount(p.bytes).catch(() => null);
    if (pages === null) throw new FileError(415, "This PDF couldn't be opened. It may be damaged or password-protected.");
  } else if (s.kind === "text") {
    const ex = await extractText(p.bytes, s.mime, s.kind);
    textKey = await saveText(id, blobKey, ex.text);
    textChars = ex.text.length;
    meta = ex.meta;
    status = "ready";
  } else if (s.kind === "other") {
    status = "ready"; // stored, but there is nothing to read
  }

  const [row] = await db()
    .insert(schema.files)
    .values({ ...tenant(), id, name, mime: s.mime, size: p.bytes.length, kind: s.kind, status, pages, textKey, textChars, sha256: sha, blobKey, ownerUserId: me(), meta, origin: "user", trusted: false, channelId: p.channelId ?? null, conversationId: p.conversationId ?? null })
    .returning();
  return { row: row!, needsExtraction: status === "processing" };
};

/** Writes extracted text to the store and its chunks to Postgres (for search). */
const saveText = async (fileId: string, blobKey: string, text: string) => {
  const key = `${blobKey}.txt`;
  await fileStore().put(key, new TextEncoder().encode(text), "text/plain; charset=utf-8");
  await db().delete(schema.fileChunks).where(inWs(schema.fileChunks, eq(schema.fileChunks.fileId, fileId)));
  const chunks = chunkText(text);
  for (let i = 0; i < chunks.length; i += 200) {
    await db().insert(schema.fileChunks).values(chunks.slice(i, i + 200).map((c) => ({ ...tenant(), fileId, ...c })));
  }
  return key;
};

/** The extraction function's work: text, pages and outline, then `ready`; or `failed` with a plain error. */
export const extractAndStore = async (fileId: string) => {
  const row = await getFileRow(fileId, null);
  if (!row || row.status !== "processing") return { status: row?.status ?? "missing" };
  const bytes = await fileStore().get(row.blobKey);
  if (!bytes) return markFailed(fileId, "The file's bytes are missing.");
  const ex = await extractText(bytes, row.mime, row.kind);
  const textKey = await saveText(row.id, row.blobKey, ex.text);
  await db()
    .update(schema.files)
    .set({ status: "ready", error: null, textKey, textChars: ex.text.length, pages: ex.pages ?? row.pages, meta: { ...row.meta, ...ex.meta } })
    .where(inWs(schema.files, eq(schema.files.id, fileId)));
  return { status: "ready", textChars: ex.text.length, pages: ex.pages ?? row.pages };
};

export const markFailed = async (fileId: string, error: string) => {
  await db().update(schema.files).set({ status: "failed", error: error.slice(0, 300) }).where(inWs(schema.files, eq(schema.files.id, fileId)));
  return { status: "failed" as const, error };
};

/** A slice of the extracted text, by characters. */
export const readText = async (row: FileRow, from = 0, to = from + READ_SPAN) => {
  const total = row.textChars ?? 0;
  const text = row.textKey ? ((await fileStore().get(row.textKey))?.toString("utf8") ?? "") : "";
  const f = Math.max(0, Math.min(Math.floor(from), text.length));
  const t = Math.max(f, Math.min(Math.floor(to), text.length));
  return { text: text.slice(f, t), from: f, to: t, total: text.length || total };
};

/** Validates files for a message: they exist, are the user's, haven't failed, and fit the limits. */
export const filesForMessage = async (ids: string[], ownerUserId: string) => {
  const unique = [...new Set(ids)];
  if (unique.length > FILE_LIMITS.maxFilesPerMessage) throw new FileError(400, `At most ${FILE_LIMITS.maxFilesPerMessage} files per message.`);
  if (unique.length === 0) return [];
  const rows = await db().select().from(schema.files).where(inWs(schema.files, inArray(schema.files.id, unique), isNull(schema.files.deletedAt)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: FileRow[] = [];
  for (const id of unique) {
    const r = byId.get(id);
    if (!r || r.origin !== "user" || r.ownerUserId !== ownerUserId) throw new FileError(404, "File not found.");
    if (r.status === "failed") throw new FileError(400, `${r.name} couldn't be read, so it can't be sent.`);
    out.push(r);
  }
  if (out.reduce((n, r) => n + r.size, 0) > FILE_LIMITS.maxMessageBytes) throw new FileError(413, `Too much at once. ${FILE_LIMITS.maxMessageBytes / 1024 / 1024} MB per message max.`);
  return out;
};

/** Records where files were sent: agents in that channel can reach them. */
export const recordUses = async (fileIds: string[], channelId: string, postId: string) => {
  for (const fileId of fileIds) await db().insert(schema.fileUses).values({ ...tenant(), fileId, channelId, postId }).onConflictDoNothing();
};

/** The file, if it is the user's and a run in this channel (or one carrying it on its message) may read it. */
export const reachableFile = async (fileId: string, channelId: string, ownerUserId: string, carried: string[] = []) => {
  const row = await getFileRow(fileId, ownerUserId);
  if (!row) return null;
  if (carried.includes(fileId)) return row;
  const [use] = await db().select().from(schema.fileUses).where(inWs(schema.fileUses, eq(schema.fileUses.fileId, fileId), eq(schema.fileUses.channelId, channelId))).limit(1);
  return use ? row : null;
};

/** Snippets that match the query in reachable files. Every word must appear in a chunk. */
export const searchFiles = async (query: string, channelId: string, ownerUserId: string, opts: { fileId?: string; carried?: string[]; limit?: number } = {}) => {
  const words = query.trim().split(/\s+/).filter((w) => w.length > 1).slice(0, 8);
  if (!words.length) return [];
  const reach = await db()
    .select({ fileId: schema.fileUses.fileId })
    .from(schema.fileUses)
    .where(inWs(schema.fileUses, eq(schema.fileUses.channelId, channelId)));
  let ids = [...new Set([...reach.map((r) => r.fileId), ...(opts.carried ?? [])])];
  if (opts.fileId) ids = ids.filter((i) => i === opts.fileId);
  if (!ids.length) return [];
  // Only the user's own files.
  ids = (await db().select({ id: schema.files.id }).from(schema.files).where(inWs(schema.files, inArray(schema.files.id, ids), eq(schema.files.ownerUserId, ownerUserId), isNull(schema.files.deletedAt)))).map((r) => r.id);
  if (!ids.length) return [];
  const esc = (w: string) => `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const rows = await db()
    .select()
    .from(schema.fileChunks)
    .where(inWs(schema.fileChunks, inArray(schema.fileChunks.fileId, ids), ...words.map((w) => ilike(schema.fileChunks.text, esc(w)))))
    .orderBy(schema.fileChunks.fileId, schema.fileChunks.idx)
    .limit(opts.limit ?? 8);
  const names = new Map((await db().select({ id: schema.files.id, name: schema.files.name }).from(schema.files).where(inWs(schema.files, inArray(schema.files.id, ids)))).map((r) => [r.id, r.name]));
  return rows.map((c) => {
    const at = Math.max(0, c.text.toLowerCase().indexOf(words[0]!.toLowerCase()));
    const s = Math.max(0, at - 200);
    return { fileId: c.fileId, name: names.get(c.fileId) ?? "", at: c.start + at, snippet: c.text.slice(s, at + 300).replace(/\s+/g, " ").trim() };
  });
};

/** The manifest line the model sees for a file, e.g. `[file f_x "q3.pdf" · PDF · 12 pages · 3.4 MB]`. */
export const manifestLine = (f: { id: string; name: string; mime: string; kind: string; size: number; pages?: number | null }) =>
  `[file ${f.id} "${f.name.replace(/"/g, "'")}" · ${typeLabel(f.mime, f.kind as never)}${f.pages ? ` · ${f.pages} page${f.pages === 1 ? "" : "s"}` : ""} · ${humanSize(f.size)}]`;
