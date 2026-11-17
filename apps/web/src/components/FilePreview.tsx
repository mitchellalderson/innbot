// Preview of a file sent in chat, in the right column: images inline, PDFs in the browser's own
// viewer, text and code from the extracted text, CSV and sheets as a table. Download always.
import { authHeaders } from "../lib/auth";
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import type { FileRef } from "@innbot/shared";
import { api } from "../lib/api";
import { fileContentUrl, loadFileRef, useFileRefs } from "../lib/files";
import { fileSize } from "../lib/fileChips";
import { FileIcon } from "./FileChips";
import { Markdown } from "./Markdown";
import { Spinner } from "./ui";

const MAX_ROWS = 200;
const TEXT_SLICE = 20_000;

/** Parses delimited text (quotes and escaped quotes handled), stopping after `limit` rows. */
export function parseDelimited(src: string, limit: number): { rows: string[][]; more: boolean } {
  const firstLine = src.slice(0, src.indexOf("\n") >>> 0);
  const delim = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
      if (rows.length > limit) return { rows: rows.slice(0, limit), more: true };
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

const isMarkdown = (f: FileRef) => f.mime === "text/markdown" || /\.(md|markdown)$/i.test(f.name);
// Prose reads as text; anything else the server calls text (code, JSON, YAML) reads as code.
const isPlain = (f: FileRef) => f.kind === "document" || /\.(txt|log)$/i.test(f.name) || (f.mime === "text/plain" && !/\.\w+$/.test(f.name));
const isDelimited = (f: FileRef) => /^text\/(csv|tab-separated-values)/.test(f.mime) || /\.(csv|tsv)$/i.test(f.name);

export function FilePreviewBody({ fileId }: { fileId: string }) {
  const ref = useFileRefs((s) => s.refs[fileId]);
  useEffect(() => {
    loadFileRef(fileId);
  }, [fileId]);

  if (!ref) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-muted">
        <Spinner /> Loading…
      </div>
    );
  }
  if (ref === "missing") return <p className="p-4 text-sm text-muted">This file is no longer available.</p>;

  const url = fileContentUrl(ref.id);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-subtle px-4 py-3">
        <FileIcon kind={ref.kind} className="text-muted" />
        <p className="min-w-0 flex-1 truncate text-sm text-muted">
          {fileSize(ref.size)}
          {ref.pages ? ` · ${ref.pages} ${ref.pages === 1 ? "page" : "pages"}` : ""}
          {ref.status === "processing" && " · Reading"}
          {ref.status === "failed" && <span className="text-danger-text"> · Couldn't read</span>}
        </p>
        <a href={fileContentUrl(ref.id, true)} download={ref.name} className="btn btn-secondary btn-sm">
          <Download size={14} strokeWidth={1.75} />
          Download
        </a>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <Body file={ref} url={url} />
      </div>
    </div>
  );
}

function Body({ file, url }: { file: FileRef; url: string }) {
  switch (file.kind) {
    case "image":
      return (
        <div className="p-4">
          <img src={url} alt={file.name} className="max-w-full rounded-md border border-subtle" />
        </div>
      );
    case "pdf":
      return (
        <object data={url} type="application/pdf" aria-label={file.name} className="block h-full min-h-[480px] w-full">
          <p className="p-4 text-sm text-muted">This browser can't show PDFs here. Use Download.</p>
        </object>
      );
    case "sheet":
      return <SheetPreview file={file} url={url} />;
    case "text":
    case "document":
      return <TextPreview file={file} />;
    default:
      return <p className="p-4 text-sm text-muted">No preview for this file type. Use Download.</p>;
  }
}

type Loaded<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ok"; value: T };

/** GET /files/:id/text, the first slice. Waits while the server is still reading the file. */
function useFileText(file: FileRef, enabled = true): Loaded<{ text: string; total: number }> {
  const [out, setOut] = useState<Loaded<{ text: string; total: number }>>({ state: "loading" });
  useEffect(() => {
    if (!enabled) return;
    if (file.status === "processing" || file.status === "uploading") return setOut({ state: "loading" });
    if (file.status === "failed") return setOut({ state: "error", message: file.error ?? "Couldn't read this file." });
    let live = true;
    setOut({ state: "loading" });
    api
      .fileText({ params: { id: file.id }, query: { from: 0, to: TEXT_SLICE } })
      .then((r) => live && setOut({ state: "ok", value: { text: r.text, total: r.total } }))
      .catch(() => live && setOut({ state: "error", message: "Couldn't load the text." }));
    return () => {
      live = false;
    };
  }, [file.id, file.status, file.error, enabled]);
  return out;
}

function Waiting({ file }: { file: FileRef }) {
  return (
    <div className="flex items-center gap-2 p-4 text-sm text-muted">
      <Spinner /> {file.status === "processing" ? "Reading the file…" : "Loading…"}
    </div>
  );
}

function TextPreview({ file }: { file: FileRef }) {
  const t = useFileText(file);
  if (t.state === "loading") return <Waiting file={file} />;
  if (t.state === "error") return <p className="p-4 text-sm text-muted">{t.message} Use Download.</p>;
  const { text, total } = t.value;
  return (
    <div className="p-4">
      {isMarkdown(file) ? (
        <Markdown text={text} className="text-base text-text" />
      ) : isPlain(file) ? (
        <p className="whitespace-pre-wrap break-words text-base text-text">{text}</p>
      ) : (
        <pre className="overflow-x-auto whitespace-pre font-mono text-sm text-text">{text}</pre>
      )}
      {total > text.length && <p className="mt-3 text-xs text-subtle">Showing the first {text.length.toLocaleString()} of {total.toLocaleString()} characters. Download for the rest.</p>}
    </div>
  );
}

function SheetPreview({ file, url }: { file: FileRef; url: string }) {
  // CSV/TSV: read the bytes directly. Other sheets: the server's extracted text, read as a table.
  const direct = isDelimited(file);
  const extracted = useFileText(file, !direct);
  const [raw, setRaw] = useState<Loaded<string>>({ state: "loading" });
  useEffect(() => {
    if (!direct) return;
    let live = true;
    authHeaders()
      .then((headers) => fetch(url, { headers }))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((s) => live && setRaw({ state: "ok", value: s }))
      .catch(() => live && setRaw({ state: "error", message: "Couldn't load the file." }));
    return () => {
      live = false;
    };
  }, [direct, url]);

  const src: Loaded<string> = direct ? raw : extracted.state === "ok" ? { state: "ok", value: extracted.value.text } : extracted;
  if (src.state === "loading") return <Waiting file={file} />;
  if (src.state === "error") return <p className="p-4 text-sm text-muted">{src.message} Use Download.</p>;
  const { rows, more } = parseDelimited(src.value, MAX_ROWS + 1);
  if (rows.length < 1) return <p className="p-4 text-sm text-muted">This sheet is empty.</p>;
  const [head, ...body] = rows;
  const shown = body.slice(0, MAX_ROWS);
  return (
    <div className="p-4">
      <div className="overflow-x-auto rounded-md border border-subtle">
        <table className="w-max min-w-full border-collapse text-sm">
          <thead className="bg-surface-1">
            <tr>
              {head!.map((h, i) => (
                <th key={i} scope="col" className="whitespace-nowrap border-b border-subtle px-2 py-1 text-left font-medium text-text">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={i} className="border-b border-subtle last:border-0">
                {head!.map((_, j) => (
                  <td key={j} className="max-w-[240px] truncate whitespace-nowrap px-2 py-1 text-muted" title={r[j]}>
                    {r[j] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(more || body.length > MAX_ROWS) && <p className="mt-3 text-xs text-subtle">Showing the first {MAX_ROWS} rows. Download for the rest.</p>}
    </div>
  );
}
