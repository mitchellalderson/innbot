// Blob storage for uploaded files (docs/research/file-uploads.md). Bytes live here, never in
// Postgres, events or thread history. Keys are per workspace and user, content-addressed within them:
// `orgs/<orgId>/users/<userId>/<sha256>` (rows from before accounts keep `users/local/<sha256>`), plus
// derived keys such as `<that>.txt` for extracted text.
import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AwsClient } from "aws4fetch";

export interface FileStore {
  put(key: string, bytes: Uint8Array, contentType?: string): Promise<void>;
  /** Null when the key is missing. */
  get(key: string): Promise<Buffer | null>;
  /** Bytes [start, end) of an object; shorter at the end of the object. */
  getRange(key: string, start: number, end: number): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
/** Keys are `/`-separated segments; no empty, `.` or `..` segments, so a key can't leave its folder. */
const checkKey = (key: string) => {
  const parts = key.split("/");
  if (parts.length > 6 || !parts.every((p) => SAFE_SEGMENT.test(p) && !/^\.+$/.test(p))) throw new Error(`Bad file store key: ${key}`);
  return key;
};

/** The store key of a user's file bytes. Same bytes from two users are two objects. */
export const userBlobKey = (orgId: string, userId: string, sha: string) => `orgs/${orgId}/users/${userId}/${sha}`;

/** Local disk: `<dir>/<key>`. Writes are atomic enough for content-addressed keys (same bytes). */
export const localFileStore = (dir: string): FileStore => {
  const path = (key: string) => join(dir, checkKey(key));
  return {
    async put(key, bytes) {
      const p = path(key);
      await mkdir(dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, bytes);
      await rename(tmp, p);
    },
    async get(key) {
      return readFile(path(key)).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
    },
    async getRange(key, start, end) {
      const p = path(key);
      const s = await stat(p).catch(() => null);
      if (!s) return null;
      const from = Math.max(0, Math.min(start, s.size));
      const len = Math.max(0, Math.min(end, s.size) - from);
      const fh = await open(p, "r");
      try {
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, from);
        return buf;
      } finally {
        await fh.close();
      }
    },
    async delete(key) {
      await rm(path(key), { force: true });
    },
  };
};

export interface S3Options {
  endpoint: string; // e.g. https://<account>.r2.cloudflarestorage.com or http://localhost:9000
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  prefix?: string;
}

/** S3-compatible (S3, R2, MinIO), path-style URLs, signed with SigV4. */
export const s3FileStore = (o: S3Options): FileStore => {
  const aws = new AwsClient({ accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey, region: o.region ?? "auto", service: "s3" });
  const url = (key: string) => `${o.endpoint.replace(/\/$/, "")}/${o.bucket}/${o.prefix ?? ""}${checkKey(key)}`;
  const read = async (key: string, headers?: Record<string, string>) => {
    const res = await aws.fetch(url(key), { headers });
    if (res.status === 404) return null;
    if (res.status === 416) return Buffer.alloc(0);
    if (!res.ok) throw new Error(`File store read failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  };
  return {
    async put(key, bytes, contentType) {
      const res = await aws.fetch(url(key), { method: "PUT", body: bytes, headers: { "content-type": contentType ?? "application/octet-stream" } });
      if (!res.ok) throw new Error(`File store write failed (${res.status})`);
    },
    get: (key) => read(key),
    getRange: (key, start, end) => (end <= start ? Promise.resolve(Buffer.alloc(0)) : read(key, { range: `bytes=${start}-${end - 1}` })),
    async delete(key) {
      const res = await aws.fetch(url(key), { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(`File store delete failed (${res.status})`);
    },
  };
};

let current: FileStore | null = null;

/** The process-wide store, from env: FILE_STORE=s3 (with S3_* vars) or local at DATA_DIR/../files. */
export const fileStore = (): FileStore => {
  if (current) return current;
  const e = process.env;
  if (e.FILE_STORE === "s3") {
    const need = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].filter((k) => !e[k]);
    if (need.length) throw new Error(`FILE_STORE=s3 needs ${need.join(", ")}`);
    current = s3FileStore({
      endpoint: e.S3_ENDPOINT!,
      bucket: e.S3_BUCKET!,
      accessKeyId: e.S3_ACCESS_KEY_ID!,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY!,
      region: e.S3_REGION || "auto",
      prefix: e.S3_PREFIX || "",
    });
  } else {
    current = localFileStore(e.FILE_DIR || new URL("../../../../.data/files", import.meta.url).pathname);
  }
  return current;
};

/** Tests: use a given store. */
export const setFileStore = (s: FileStore | null) => {
  current = s;
};
