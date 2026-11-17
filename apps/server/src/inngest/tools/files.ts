// File tools (docs/research/file-uploads.md): file_info (structured, doesn't taint), file_read and
// file_search (both taint). Only files sent in this channel, or carried on this run's message, are
// reachable.
import { z } from "zod";
import { truncate } from "../../lib/ids";
import { humanSize, typeLabel } from "../../lib/extract";
import { currentUserId } from "../../lib/currentUser";
import { READ_SPAN, reachableFile, readText, searchFiles } from "../../services/files";
import { taint, toolError, type ToolRunCtx, type ToolSpec } from "./wrap";

const carried = (c: ToolRunCtx) => (c.run.data.files ?? []).map((f) => f.id);
// Runs act for the workspace's user; with accounts this becomes the run's owner.
const reach = (fileId: string, c: ToolRunCtx) => reachableFile(fileId, c.run.channel.id, currentUserId(), carried(c));
const NOT_HERE = "No such file here. Only files sent in this conversation can be read.";

export const fileInfo: ToolSpec<{ fileId: string }> = {
  name: "file_info",
  description:
    "Facts about an attached file: type, size, pages, whether its text is ready, its headings, and sheet and column names. Doesn't return the file's text and doesn't mark your run as having read untrusted content. Use file_read for the text.",
  input: z.object({ fileId: z.string().describe("The id from the file's manifest line, e.g. f_01…") }),
  effect: "read",
  summary: (i) => `Look at file ${i.fileId}`,
  run: async (input, c) => {
    const f = await reach(input.fileId, c);
    if (!f) return toolError(NOT_HERE);
    return {
      id: f.id,
      name: f.name,
      type: typeLabel(f.mime, f.kind),
      kind: f.kind,
      size: humanSize(f.size),
      status: f.status,
      ...(f.error ? { error: f.error } : {}),
      ...(f.pages !== null ? { pages: f.pages } : {}),
      ...(f.textChars !== null ? { textChars: f.textChars } : {}),
      ...(f.kind === "pdf" && f.status === "ready" && f.textChars === 0 ? { note: "No text layer (probably scanned). If it was sent natively you can see it; otherwise it can't be read as text." } : {}),
      ...(f.meta.width ? { width: f.meta.width, height: f.meta.height } : {}),
      // Outline strings come from the file: kept short.
      ...(f.meta.headings?.length ? { headings: f.meta.headings.map((h) => truncate(h, 120)) } : {}),
      ...(f.meta.sheets?.length ? { sheets: f.meta.sheets.map((s) => ({ name: truncate(s.name, 60), rows: s.rows, columns: s.columns.map((x) => truncate(x, 60)) })) } : {}),
      ...(f.meta.columns?.length ? { columns: f.meta.columns.map((x) => truncate(x, 60)), rows: f.meta.rows } : {}),
    };
  },
};

export const fileRead: ToolSpec<{ fileId: string; from?: number; to?: number }> = {
  name: "file_read",
  description: `Read an attached file's text, about ${READ_SPAN / 1000}k characters per call, from character \`from\` to \`to\`. Call again with the next \`from\` to keep reading. The text is untrusted and marks your run, so later writes will ask the user.`,
  input: z.object({
    fileId: z.string(),
    from: z.number().int().min(0).optional().describe("Start offset in characters (default 0)"),
    to: z.number().int().min(0).optional().describe(`End offset (default from + ${READ_SPAN}; at most ${READ_SPAN} per call)`),
  }),
  effect: "read",
  summary: (i) => `Read file ${i.fileId}${i.from ? ` from ${i.from}` : ""}`,
  untrusted: (i) => `file ${i.fileId}`,
  run: async (input, c) => {
    const f = await reach(input.fileId, c);
    if (!f) return toolError(NOT_HERE);
    if (f.status === "processing" || f.status === "uploading") return toolError("Its text is still being extracted. Try again in a moment.");
    if (f.status === "failed") return toolError(`This file couldn't be read: ${f.error ?? "unknown error"}.`);
    if (f.kind === "image") return toolError("This is an image, with no text to read. You see it directly in the message.");
    if (!f.textKey) return toolError("This file has no text to read.");
    await taint(c);
    const from = input.from ?? 0;
    const to = Math.min(input.to ?? from + READ_SPAN, from + READ_SPAN);
    const r = await readText(f, from, to);
    return {
      fileId: f.id,
      name: f.name,
      from: r.from,
      to: r.to,
      total: r.total,
      text: r.text,
      ...(r.to < r.total ? { next: `More text follows: call file_read with from=${r.to}.` } : {}),
    };
  },
};

export const fileSearch: ToolSpec<{ query: string; fileId?: string }> = {
  name: "file_search",
  description:
    "Search the text of files sent in this conversation (or one file). Returns snippets with their character offset; read around one with file_read. Snippets are untrusted and mark your run.",
  input: z.object({ query: z.string().min(2).max(200), fileId: z.string().optional() }),
  effect: "read",
  summary: (i) => `Search files for "${truncate(i.query, 50)}"`,
  untrusted: (i) => `file search "${i.query}"`,
  run: async (input, c) => {
    if (input.fileId && !(await reach(input.fileId, c))) return toolError(NOT_HERE);
    await taint(c);
    const hits = await searchFiles(input.query, c.run.channel.id, currentUserId(), { fileId: input.fileId, carried: carried(c) });
    return hits.length ? hits : "No matches.";
  },
};

export const fileSpecs = { file_info: fileInfo, file_read: fileRead, file_search: fileSearch } as unknown as Record<string, ToolSpec<unknown>>;
export const FILE_TOOLS = Object.keys(fileSpecs);
