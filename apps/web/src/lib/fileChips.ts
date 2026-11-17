// The composer's file chips as a pure state machine: queued → uploading → done, or error.
// Limits come from the shared contract and are checked before anything is uploaded.
import { FILE_LIMITS, type FileKind, type FileRef } from "@innbot/shared";

export type ChipStatus = "queued" | "uploading" | "done" | "error";

export type Chip = {
  key: string;
  name: string;
  size: number;
  mime: string;
  kind: FileKind;
  status: ChipStatus;
  /** 0–1 while uploading. */
  progress: number;
  file: FileRef | null;
  error: string | null;
  /** Errors from the network can be retried; limit errors can't. */
  retryable: boolean;
};

export type Incoming = { key: string; name: string; size: number; type: string };

export type ChipAction =
  | { type: "add"; files: Incoming[] }
  | { type: "start"; key: string }
  | { type: "progress"; key: string; progress: number }
  | { type: "done"; key: string; file: FileRef }
  | { type: "fail"; key: string; error: string; retryable?: boolean }
  | { type: "retry"; key: string }
  | { type: "remove"; key: string }
  | { type: "clear" };

const MB = 1024 * 1024;
export const LIMIT_WORDS = {
  tooLarge: `Too large. ${FILE_LIMITS.maxFileBytes / MB} MB max.`,
  tooMany: `${FILE_LIMITS.maxFilesPerMessage} files max.`,
  overTotal: `Over ${FILE_LIMITS.maxMessageBytes / MB} MB for one message.`,
  empty: "This file is empty.",
  network: "Couldn't upload.",
} as const;

const EXT: Record<string, FileKind> = {
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", heic: "image", svg: "image",
  pdf: "pdf",
  doc: "document", docx: "document", rtf: "document", odt: "document", pptx: "document",
  csv: "sheet", tsv: "sheet", xls: "sheet", xlsx: "sheet", ods: "sheet",
  txt: "text", md: "text", markdown: "text", json: "text", yaml: "text", yml: "text", xml: "text", html: "text", css: "text", log: "text",
  js: "text", jsx: "text", ts: "text", tsx: "text", py: "text", rb: "text", go: "text", rs: "text", java: "text", c: "text", h: "text",
  cpp: "text", sh: "text", sql: "text", toml: "text", ini: "text", lua: "text", swift: "text", kt: "text",
};

/** A best guess for the icon before the server sniffs the real type. */
export function guessKind(name: string, mime: string): FileKind {
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/csv" || mime.includes("spreadsheet") || mime.includes("excel")) return "sheet";
  if (mime.includes("wordprocessing") || mime === "application/msword") return "document";
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (EXT[ext]) return EXT[ext];
  if (mime.startsWith("text/") || mime === "application/json") return "text";
  return "other";
}

const live = (c: Chip) => c.status !== "error";

/** Adds files, marking any that break a limit with a plain error instead of queueing them. */
export function admit(chips: Chip[], files: Incoming[]): Chip[] {
  const out = [...chips];
  let count = chips.filter(live).length;
  let bytes = chips.filter(live).reduce((n, c) => n + c.size, 0);
  for (const f of files) {
    const base: Chip = { key: f.key, name: f.name, size: f.size, mime: f.type, kind: guessKind(f.name, f.type), status: "queued", progress: 0, file: null, error: null, retryable: false };
    let error: string | null = null;
    if (f.size > FILE_LIMITS.maxFileBytes) error = LIMIT_WORDS.tooLarge;
    else if (f.size === 0) error = LIMIT_WORDS.empty;
    else if (count + 1 > FILE_LIMITS.maxFilesPerMessage) error = LIMIT_WORDS.tooMany;
    else if (bytes + f.size > FILE_LIMITS.maxMessageBytes) error = LIMIT_WORDS.overTotal;
    if (error) out.push({ ...base, status: "error", error });
    else {
      out.push(base);
      count++;
      bytes += f.size;
    }
  }
  return out;
}

export function chipReducer(chips: Chip[], a: ChipAction): Chip[] {
  const patch = (key: string, p: Partial<Chip>, when?: (c: Chip) => boolean) =>
    chips.map((c) => (c.key === key && (!when || when(c)) ? { ...c, ...p } : c));
  switch (a.type) {
    case "add":
      return admit(chips, a.files);
    case "start":
      return patch(a.key, { status: "uploading", progress: 0, error: null }, (c) => c.status === "queued");
    case "progress":
      return patch(a.key, { progress: Math.max(0, Math.min(1, a.progress)) }, (c) => c.status === "uploading");
    case "done":
      return patch(a.key, { status: "done", progress: 1, file: a.file, error: null }, (c) => c.status === "uploading");
    case "fail":
      return patch(a.key, { status: "error", error: a.error, retryable: a.retryable ?? true, progress: 0 }, (c) => c.status === "uploading" || c.status === "queued");
    case "retry":
      return patch(a.key, { status: "queued", error: null, retryable: false, progress: 0 }, (c) => c.status === "error" && c.retryable);
    case "remove":
      return chips.filter((c) => c.key !== a.key);
    case "clear":
      return [];
  }
}

/** What the composer may do with these chips right now. */
export function chipSummary(chips: Chip[]) {
  return {
    busy: chips.some((c) => c.status === "queued" || c.status === "uploading"),
    blocked: chips.some((c) => c.status === "error"),
    fileIds: chips.filter((c) => c.status === "done" && c.file).map((c) => c.file!.id),
  };
}

export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < MB) return `${Math.round(n / 1024)} KB`;
  const mb = n / MB;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
