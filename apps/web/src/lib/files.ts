// File uploads and reads. Upload uses XHR (fetch has no upload progress). In mock mode the bytes
// stay in the browser as object URLs. Chips per channel live in a small store so uploads keep
// going while the user looks at another conversation.
import { authHeaders } from "./auth";
import { create } from "zustand";
import type { FileRef } from "@innbot/shared";
import { ApiError, api, getTransport } from "./api";
import { getMock } from "./boot";
import { LIMIT_WORDS, chipReducer, type Chip, type ChipAction } from "./fileChips";

export type UploadOpts = { onProgress: (fraction: number) => void; signal: AbortSignal; channelId?: string };

/** POST /api/files (multipart, field "file") → { file: FileRef }. */
export function uploadFile(file: File, opts: UploadOpts): Promise<FileRef> {
  const mock = getTransport().kind === "mock" ? getMock() : null;
  if (mock) return mock.uploadFile(file, opts);
  return authHeaders().then((headers) => new Promise<FileRef>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/files");
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && opts.onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = xhr.response as { file?: FileRef; error?: { code?: string; message?: string } } | null;
      if (xhr.status >= 200 && xhr.status < 300 && body?.file) resolve(body.file);
      else reject(new ApiError(xhr.status, body?.error?.code ?? "upload_failed", body?.error?.message ?? LIMIT_WORDS.network));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", LIMIT_WORDS.network));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    opts.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    const form = new FormData();
    form.append("file", file, file.name);
    if (opts.channelId) form.append("channelId", opts.channelId);
    xhr.send(form);
  }));
}

/** Where the original bytes are: for previews, or with `download` for the Download button. */
export function fileContentUrl(id: string, download = false): string {
  const mock = getTransport().kind === "mock" ? getMock() : null;
  return mock ? mock.fileUrl(id) : `/api/files/${encodeURIComponent(id)}/content${download ? "?download=1" : ""}`;
}

/** Turns a server error into the words on the chip. */
function uploadError(e: unknown): { error: string; retryable: boolean } {
  if (e instanceof ApiError) {
    if (e.status === 413) return { error: LIMIT_WORDS.tooLarge, retryable: false };
    if (e.status === 415) return { error: "Can't read this file type.", retryable: false };
    if (e.status === 400 && e.message) return { error: e.message, retryable: false };
  }
  return { error: LIMIT_WORDS.network, retryable: true };
}

// ---- Composer chips, per channel ----------------------------------------------------------

type Uploads = { byChannel: Record<string, Chip[]> };
export const useUploads = create<Uploads>(() => ({ byChannel: {} }));

const blobs = new Map<string, File>();
const inflight = new Map<string, AbortController>();
const CONCURRENT = 3;
const NONE: Chip[] = [];

export const chipsFor = (s: Uploads, channelId: string) => s.byChannel[channelId] ?? NONE;

function dispatch(channelId: string, a: ChipAction) {
  useUploads.setState((s) => ({ byChannel: { ...s.byChannel, [channelId]: chipReducer(chipsFor(s, channelId), a) } }));
}

function pump(channelId: string) {
  const chips = chipsFor(useUploads.getState(), channelId);
  let running = chips.filter((c) => c.status === "uploading").length;
  for (const c of chips) {
    if (running >= CONCURRENT) break;
    if (c.status !== "queued") continue;
    const file = blobs.get(c.key);
    if (!file) {
      dispatch(channelId, { type: "fail", key: c.key, error: LIMIT_WORDS.network, retryable: false });
      continue;
    }
    running++;
    const ctl = new AbortController();
    inflight.set(c.key, ctl);
    dispatch(channelId, { type: "start", key: c.key });
    uploadFile(file, { channelId, signal: ctl.signal, onProgress: (p) => dispatch(channelId, { type: "progress", key: c.key, progress: p }) })
      .then((ref) => dispatch(channelId, { type: "done", key: c.key, file: ref }))
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        dispatch(channelId, { type: "fail", key: c.key, ...uploadError(e) });
      })
      .finally(() => {
        inflight.delete(c.key);
        pump(channelId);
      });
  }
}

let seq = 0;
export function addFiles(channelId: string, files: File[]) {
  if (!files.length) return;
  const incoming = files.map((f) => {
    const key = `up_${Date.now().toString(36)}_${seq++}`;
    blobs.set(key, f);
    return { key, name: f.name || "Pasted image", size: f.size, type: f.type };
  });
  dispatch(channelId, { type: "add", files: incoming });
  pump(channelId);
}

export function retryChip(channelId: string, key: string) {
  dispatch(channelId, { type: "retry", key });
  pump(channelId);
}

export function removeChip(channelId: string, key: string) {
  inflight.get(key)?.abort();
  inflight.delete(key);
  blobs.delete(key);
  dispatch(channelId, { type: "remove", key });
  pump(channelId);
}

/** After sending: the files now belong to the message. */
export function clearChips(channelId: string) {
  for (const c of chipsFor(useUploads.getState(), channelId)) blobs.delete(c.key);
  dispatch(channelId, { type: "clear" });
}

// ---- File refs, read on demand (the attachment carries no status) -------------------------

type Refs = { refs: Record<string, FileRef | "missing"> };
export const useFileRefs = create<Refs>(() => ({ refs: {} }));
const loading = new Set<string>();

/** Loads a file's ref once, and again every few seconds while text extraction runs. */
export function loadFileRef(id: string) {
  if (loading.has(id)) return;
  loading.add(id);
  let wait = 2000;
  const tick = () => {
    api
      .getFile({ params: { id } })
      .then((ref) => {
        useFileRefs.setState((s) => ({ refs: { ...s.refs, [id]: ref } }));
        if ((ref.status === "processing" || ref.status === "uploading") && wait < 60_000) {
          setTimeout(tick, wait);
          wait *= 2;
        } else loading.delete(id);
      })
      .catch(() => {
        useFileRefs.setState((s) => ({ refs: { ...s.refs, [id]: "missing" } }));
        loading.delete(id);
      });
  };
  tick();
}

export function putFileRef(ref: FileRef) {
  useFileRefs.setState((s) => ({ refs: { ...s.refs, [ref.id]: ref } }));
}
