// File type sniffing and text extraction (docs/research/file-uploads.md). Pure functions over bytes:
// the upload route and the extraction function store what these return.
import { fileTypeFromBuffer } from "file-type";
import type { FileKind } from "@innbot/shared";
import type { FileMeta } from "../db/schema";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Image types models take natively. Other images are stored as files only. */
export const NATIVE_IMAGE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Text-ish extensions and the mime we record for them (never text/html: we serve uploads back). */
const TEXT_EXT: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
};

/** What an extension promises, for the mismatch check. Unknown extensions promise nothing. */
const EXT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  docx: DOCX,
  xlsx: XLSX,
};

export const extOf = (name: string) => (/\.([a-z0-9]{1,10})$/i.exec(name)?.[1] ?? "").toLowerCase();

/** Valid UTF-8 with no NULs in the first 64KB: treat as text. */
const looksLikeText = (bytes: Uint8Array) => {
  const head = bytes.subarray(0, 65536);
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head.length < bytes.length ? trimPartialUtf8(head) : head);
    return true;
  } catch {
    return false;
  }
};

/** Drops a multi-byte character cut off at the end of a slice. */
const trimPartialUtf8 = (b: Uint8Array) => {
  let end = b.length;
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const c = b[end - i]!;
    if ((c & 0xc0) === 0x80) continue; // continuation byte
    if ((c & 0xc0) === 0xc0) end -= i; // lead byte of a cut character
    break;
  }
  return b.subarray(0, end);
};

export const kindOf = (mime: string): FileKind => {
  if (NATIVE_IMAGE.has(mime)) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === DOCX) return "document";
  if (mime === XLSX || mime === "text/csv" || mime === "text/tab-separated-values") return "sheet";
  if (mime.startsWith("text/") || mime === "application/json") return "text";
  return "other";
};

export type Sniffed = { ok: true; mime: string; kind: FileKind } | { ok: false; message: string };

/** The real type, from the bytes. The client's content type is never trusted. */
export const sniff = async (bytes: Uint8Array, name: string): Promise<Sniffed> => {
  const ext = extOf(name);
  const found = await fileTypeFromBuffer(bytes).catch(() => undefined);
  let mime: string;
  if (found) mime = found.mime;
  else if (looksLikeText(bytes)) mime = TEXT_EXT[ext] ?? "text/plain";
  else mime = "application/octet-stream";
  const promised = EXT_MIME[ext] ?? (TEXT_EXT[ext] ? "text" : null);
  if (promised) {
    const matches = promised === "text" ? kindOf(mime) === "text" || kindOf(mime) === "sheet" : mime === promised;
    if (!matches) return { ok: false, message: `This file isn't a real .${ext}. Its contents don't match its name.` };
  }
  return { ok: true, mime, kind: kindOf(mime) };
};

/** A short type label for the manifest line. */
export const typeLabel = (mime: string, kind: FileKind) => {
  if (kind === "pdf") return "PDF";
  if (mime === DOCX) return "Word";
  if (mime === XLSX) return "Excel";
  if (mime === "text/csv") return "CSV";
  if (mime === "text/markdown") return "Markdown";
  if (kind === "image") return `Image (${mime.slice(6).toUpperCase()})`;
  if (kind === "text") return "Text";
  return mime;
};

export const humanSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

export interface Extracted {
  text: string;
  pages: number | null;
  meta: FileMeta;
}

const headingsOf = (md: string) =>
  [...md.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1]!.trim().slice(0, 120)).slice(0, 60);

/** Counts pages without extracting text (fast; used at upload to decide native PDFs). */
export const pdfPageCount = async (bytes: Uint8Array): Promise<number> => {
  const { getDocumentProxy } = await import("unpdf");
  return (await getDocumentProxy(new Uint8Array(bytes))).numPages;
};

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "object" ? cellObject(v as Record<string, unknown>) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// exceljs cell values can be rich text, formulas or hyperlinks.
const cellObject = (v: Record<string, unknown>): string => {
  if ("result" in v) return String(v.result ?? "");
  if ("text" in v) return String(v.text ?? "");
  if (Array.isArray(v.richText)) return (v.richText as { text: string }[]).map((r) => r.text).join("");
  if ("error" in v) return String(v.error);
  return JSON.stringify(v);
};

/** Extracts text (and an outline) by type. Throws a plain error the caller records as `failed`. */
export const extractText = async (bytes: Uint8Array, mime: string, kind: FileKind): Promise<Extracted> => {
  if (kind === "pdf") {
    const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
    const doc = await getDocumentProxy(new Uint8Array(bytes));
    const { totalPages, text } = await pdfText(doc, { mergePages: false });
    const pages = (text as string[]).map((t) => t.trim());
    // A scanned PDF has no text layer: still ready, with textChars 0.
    const body = pages.some((p) => p) ? pages.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join("\n\n") : "";
    return { text: body, pages: totalPages, meta: {} };
  }
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const mammoth = (await import("mammoth")).default;
    const buffer = Buffer.from(bytes);
    const raw = await mammoth.extractRawText({ buffer });
    const html = (await mammoth.convertToHtml({ buffer })).value;
    const headings = [...html.matchAll(/<h[1-3][^>]*>(.*?)<\/h[1-3]>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, "").trim().slice(0, 120)).filter(Boolean).slice(0, 60);
    return { text: raw.value.trim(), pages: null, meta: { headings } };
  }
  if (mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as never);
    const parts: string[] = [];
    const sheets: NonNullable<FileMeta["sheets"]> = [];
    wb.eachSheet((ws) => {
      const lines: string[] = [];
      let columns: string[] = [];
      ws.eachRow({ includeEmpty: false }, (row, n) => {
        const vals = (row.values as unknown[]).slice(1); // exceljs rows are 1-based
        if (n === 1 || columns.length === 0) columns = vals.map((v) => csvCell(v).slice(0, 80));
        lines.push(vals.map(csvCell).join(","));
      });
      sheets.push({ name: ws.name, rows: Math.max(0, lines.length - 1), columns: columns.slice(0, 60) });
      parts.push(`## Sheet: ${ws.name}\n${lines.join("\n")}`);
    });
    return { text: parts.join("\n\n"), pages: null, meta: { sheets } };
  }
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  if (mime === "text/csv" || mime === "text/tab-separated-values") {
    const Papa = (await import("papaparse")).default;
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: true, preview: 0 });
    const rows = parsed.data;
    return { text, pages: null, meta: { columns: (rows[0] ?? []).map((c) => c.slice(0, 80)).slice(0, 60), rows: Math.max(0, rows.length - 1) } };
  }
  if (kind === "text") return { text, pages: null, meta: mime === "text/markdown" ? { headings: headingsOf(text) } : {} };
  throw new Error("This file type has no text to read.");
};

export const CHUNK = 2000;

/** Fixed-size chunks with their offsets, for search. They overlap so a phrase isn't cut in two. */
export const chunkText = (text: string, size = CHUNK, overlap = 200) => {
  const out: { idx: number; start: number; text: string }[] = [];
  for (let start = 0, idx = 0; start < text.length; start += size - overlap, idx++) {
    out.push({ idx, start, text: text.slice(start, start + size) });
    if (start + size >= text.length) break;
  }
  return out;
};
