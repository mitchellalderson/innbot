// File chips: in the composer (upload progress, plain errors, ×) and in messages (open a preview).
import { useEffect } from "react";
import { File, FileCode, FileImage, FileSpreadsheet, FileText, RotateCw, X } from "lucide-react";
import type { FileKind, PostAttachment } from "@innbot/shared";
import { fileSize, type Chip } from "../lib/fileChips";
import { loadFileRef, useFileRefs } from "../lib/files";
import { openPanel, useUI } from "../store/ui";
import { cx } from "./ui";

export type FileAttachment = Extract<PostAttachment, { type: "file" }>;

export function FileIcon({ kind, size = 16, className }: { kind: FileKind; size?: number; className?: string }) {
  const I = kind === "image" ? FileImage : kind === "sheet" ? FileSpreadsheet : kind === "text" ? FileCode : kind === "pdf" || kind === "document" ? FileText : File;
  return <I size={size} strokeWidth={1.5} className={cx("shrink-0", className)} aria-hidden />;
}

/** A small ring that fills as the upload goes. */
export function ProgressRing({ value, size = 16 }: { value: number; size?: number }) {
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label="Uploading" className="shrink-0 -rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2} className="stroke-[var(--border-subtle)]" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.04, value))} className="stroke-[var(--accent)] transition-[stroke-dashoffset] duration-fast" />
    </svg>
  );
}

export function ComposerChip({ chip, onRemove, onRetry }: { chip: Chip; onRemove: () => void; onRetry: () => void }) {
  const err = chip.status === "error";
  return (
    <div
      className={cx("flex h-[40px] min-w-0 max-w-[260px] items-center gap-2 rounded-md border bg-surface-2 pl-2 pr-1", err ? "border-[var(--danger)]" : "border-subtle")}
      title={chip.name}
    >
      {chip.status === "uploading" || chip.status === "queued" ? <ProgressRing value={chip.progress} /> : <FileIcon kind={chip.file?.kind ?? chip.kind} className="text-muted" />}
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate text-sm text-text">{chip.name}</p>
        {err ? (
          <p className="truncate text-xs text-danger-text" role="alert">
            {chip.error}
            {chip.retryable && (
              <>
                {" "}
                <button type="button" onClick={onRetry} className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline">
                  <RotateCw size={10} strokeWidth={2} aria-hidden />
                  Retry
                </button>
              </>
            )}
          </p>
        ) : (
          <p className="truncate text-xs text-subtle">{chip.status === "queued" ? "Waiting" : chip.status === "uploading" ? `${fileSize(chip.size)} · ${Math.round(chip.progress * 100)}%` : fileSize(chip.size)}</p>
        )}
      </div>
      <button type="button" onClick={onRemove} aria-label={`Remove ${chip.name}`} className="icon-btn h-6 w-6 shrink-0">
        <X size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** A file sent with a message. Click opens the preview in the right column. */
export function MessageFileChip({ att, live = true }: { att: FileAttachment; live?: boolean }) {
  const ref = useFileRefs((s) => s.refs[att.fileId]);
  const open = useUI((s) => s.panelOpen && s.panel?.kind === "file" && s.panel.fileId === att.fileId);
  useEffect(() => {
    if (live && !ref) loadFileRef(att.fileId);
  }, [att.fileId, live, ref]);
  const status = ref && ref !== "missing" ? ref.status : null;
  const kind = ref && ref !== "missing" ? ref.kind : att.kind;
  return (
    <button
      type="button"
      onClick={() => openPanel({ kind: "file", fileId: att.fileId, name: att.name })}
      aria-pressed={open}
      className={cx(
        "flex h-[40px] min-w-0 max-w-[280px] items-center gap-2 rounded-md border bg-bg pl-2 pr-3 text-left transition-colors duration-fast hover:border-focus",
        open ? "border-focus" : "border-strong",
      )}
    >
      <FileIcon kind={kind} className="text-muted" />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-sm text-text">{att.name}</span>
        <span className="block truncate text-xs text-subtle">
          {status === "processing" ? (
            <>
              {fileSize(att.size)} · <span className="thinking-pulse">Reading</span>
            </>
          ) : status === "failed" ? (
            <>
              {fileSize(att.size)} · <span className="text-danger-text">Couldn't read</span>
            </>
          ) : ref === "missing" ? (
            "No longer available"
          ) : (
            fileSize(att.size)
          )}
        </span>
      </span>
    </button>
  );
}

export function FileChipRow({ files, live, className = "mt-2" }: { files: FileAttachment[]; live?: boolean; className?: string }) {
  if (!files.length) return null;
  return (
    <div className={cx("flex flex-wrap gap-2", className)}>
      {files.map((f) => (
        <MessageFileChip key={f.fileId} att={f} live={live} />
      ))}
    </div>
  );
}
