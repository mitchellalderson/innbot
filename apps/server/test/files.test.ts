import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentModelRequest } from "inngest/experimental/agents";
import { MessageEventData } from "@innbot/shared";
import { initDb } from "../src/db/client";
import { localFileStore, setFileStore } from "../src/lib/fileStore";
import { createUpload, extractAndStore, FileError, filesForMessage, getFileRow, isNative, recordUses } from "../src/services/files";
import { expandFiles, formatFiles } from "../src/inngest/fileParts";
import { chatRequestBody } from "../src/inngest/models";

const taintRun = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../src/services/runs", async (orig) => ({ ...(await orig<object>()), taintRun }));

const enc = (s: string) => new TextEncoder().encode(s);
// 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
// A one-page PDF with a text layer (pdf.js rebuilds the xref, so offsets needn't be exact).
const PDF = enc(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n" +
    "4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 20 100 Td (Quarterly revenue) Tj ET\nendstream endobj\n" +
    "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

beforeAll(async () => {
  await initDb({ url: "memory://" });
  setFileStore(localFileStore(mkdtempSync(join(tmpdir(), "innbot-files-"))));
});

describe("file store", () => {
  it("round-trips bytes and ranges on local disk", async () => {
    const store = localFileStore(mkdtempSync(join(tmpdir(), "innbot-store-")));
    await store.put("abc", enc("hello world"));
    expect((await store.get("abc"))?.toString()).toBe("hello world");
    expect((await store.getRange("abc", 6, 99))?.toString()).toBe("world");
    await store.delete("abc");
    expect(await store.get("abc")).toBeNull();
    await expect(store.put("../x", enc("no"))).rejects.toThrow();
  });
});

describe("uploads", () => {
  it("rejects files that are too large or aren't what their name says", async () => {
    await expect(createUpload({ bytes: new Uint8Array(25 * 1024 * 1024 + 1), name: "big.txt", ownerUserId: "local" })).rejects.toMatchObject({ status: 413, message: "Too large. 25 MB max." });
    await expect(createUpload({ bytes: PNG, name: "report.pdf", ownerUserId: "local" })).rejects.toBeInstanceOf(FileError);
    await expect(createUpload({ bytes: enc("just text"), name: "photo.png", ownerUserId: "local" })).rejects.toMatchObject({ status: 415 });
  });

  it("extracts text, CSV and PDF; images are ready and native", async () => {
    const txt = await createUpload({ bytes: enc("# Notes\nhello"), name: "notes.md", ownerUserId: "local" });
    expect(txt.row).toMatchObject({ status: "ready", kind: "text", mime: "text/markdown", textChars: 13, meta: { headings: ["Notes"] } });

    const csv = await createUpload({ bytes: enc("name,amount\nacme,10\nglobex,20\n"), name: "q3.csv", ownerUserId: "local" });
    expect(csv).toMatchObject({ needsExtraction: true, row: { status: "processing", kind: "sheet" } });
    await extractAndStore(csv.row.id);
    expect(await getFileRow(csv.row.id, "local")).toMatchObject({ status: "ready", meta: { columns: ["name", "amount"], rows: 2 } });

    const pdf = await createUpload({ bytes: PDF, name: "q3.pdf", ownerUserId: "local" });
    expect(pdf.row).toMatchObject({ status: "processing", kind: "pdf", pages: 1 });
    await extractAndStore(pdf.row.id);
    const pdfRow = (await getFileRow(pdf.row.id, "local"))!;
    expect(pdfRow).toMatchObject({ status: "ready", pages: 1 });
    expect(pdfRow.textChars).toBeGreaterThan(10);
    expect(isNative(pdfRow)).toBe(true);

    const img = await createUpload({ bytes: PNG, name: "dot.png", ownerUserId: "local" });
    expect(img.row).toMatchObject({ status: "ready", kind: "image", meta: { width: 1, height: 1, nativeMime: "image/png" } });
    expect(isNative(img.row)).toBe(true);
  });
});

describe("ownership", () => {
  it("stores bytes per user and hides one user's files from another", async () => {
    const mine = await createUpload({ bytes: enc("same bytes"), name: "a.txt", ownerUserId: "local" });
    const theirs = await createUpload({ bytes: enc("same bytes"), name: "a.txt", ownerUserId: "u_other" });
    expect(mine.row.sha256).toBe(theirs.row.sha256);
    expect(mine.row.blobKey).toBe(`users/local/${mine.row.sha256}`);
    expect(theirs.row.blobKey).toBe(`users/u_other/${theirs.row.sha256}`);
    expect(await getFileRow(theirs.row.id, "local")).toBeNull();
    await expect(filesForMessage([theirs.row.id], "local")).rejects.toMatchObject({ status: 404 });
    expect(await filesForMessage([mine.row.id], "local")).toHaveLength(1);
  });
});

describe("file_read", () => {
  it("reads a range, says where to continue, and taints the run", async () => {
    const { fileRead } = await import("../src/inngest/tools/files");
    const { row } = await createUpload({ bytes: enc("0123456789abcdefghij"), name: "a.txt", ownerUserId: "local" });
    await recordUses([row.id], "chn_1", "post_1");
    const c = { run: { channel: { id: "chn_1" }, data: { files: [] } }, runId: "run_1", callId: "tc_1" } as never;
    expect(await fileRead.run!({ fileId: row.id, from: 5, to: 10 }, c)).toMatchObject({ text: "56789", from: 5, to: 10, total: 20, next: expect.stringContaining("from=10") });
    expect(taintRun).toHaveBeenCalledWith("run_1");
    const other = { run: { channel: { id: "chn_2" }, data: { files: [] } }, runId: "run_2", callId: "tc_2" } as never;
    expect(await fileRead.run!({ fileId: row.id }, other)).toHaveProperty("~error");
  });
});

describe("what the model sees", () => {
  it("history and events carry a manifest and a marker; bytes appear only in the outgoing request", async () => {
    const { row } = await createUpload({ bytes: PNG, name: "dot.png", ownerUserId: "local" });
    const files = [{ id: row.id, name: row.name, mime: row.mime, size: row.size, kind: row.kind, pages: null, native: true }];
    const event = MessageEventData.parse({
      conversationId: "c", agentId: "a", configVersion: 1, channelId: "ch", runId: "r", text: "What's this?", postId: null,
      from: "user", fromAgentId: null, tainted: false, hops: 0, parent: null, routineId: null, files,
    });
    const b64 = PNG.toString("base64");
    expect(JSON.stringify(event)).not.toContain(b64);

    const text = `The user:\n${event.text}${formatFiles(event.files!)}`;
    expect(text).toContain(`[file ${row.id} "dot.png" · Image (PNG) · 70 B]`);
    expect(text).not.toContain(b64);

    const request = { system: "s", messages: [{ role: "user", content: text }], tools: [], turn: 1, maxTurns: 4 } as unknown as AgentModelRequest;
    const onUntrusted = vi.fn(async () => {});
    const expanded = await expandFiles(request, { onUntrusted });
    expect((request.messages[0] as { content: unknown }).content).toBe(text); // history untouched
    expect(onUntrusted).toHaveBeenCalledOnce();
    const body = chatRequestBody({ model: "anthropic/claude-sonnet-5.5", apiKey: "k", baseUrl: "https://x", anthropicCache: true }, expanded) as { messages: { content: unknown }[] };
    const parts = body.messages[1]!.content as Record<string, unknown>[];
    expect(parts.map((p) => p.type)).toEqual(["text", "image_url", "text"]);
    expect(JSON.stringify(parts[1])).toContain(`data:image/png;base64,${b64}`);
    expect(parts[2]).toHaveProperty("cache_control"); // the cache breakpoint still lands on text
  });
});
