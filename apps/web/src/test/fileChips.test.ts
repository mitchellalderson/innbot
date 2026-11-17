import { describe, expect, it } from "vitest";
import { FILE_LIMITS, type FileRef } from "@innbot/shared";
import { LIMIT_WORDS, chipReducer, chipSummary, type Chip } from "../lib/fileChips";

const ref = (id: string) => ({ id, name: "a.pdf", mime: "application/pdf", size: 10, kind: "pdf", status: "processing", error: null, pages: 1, textChars: null, origin: "user", trusted: false, createdAt: "2026-11-16T00:00:00Z" }) as FileRef;
const f = (key: string, size = 10, name = `${key}.pdf`) => ({ key, name, size, type: "application/pdf" });

describe("file chips", () => {
  it("goes queued → uploading → done, and send waits until then", () => {
    let c: Chip[] = chipReducer([], { type: "add", files: [f("a")] });
    expect(c[0]).toMatchObject({ status: "queued", kind: "pdf" });
    c = chipReducer(c, { type: "start", key: "a" });
    c = chipReducer(c, { type: "progress", key: "a", progress: 0.5 });
    expect(c[0]).toMatchObject({ status: "uploading", progress: 0.5 });
    expect(chipSummary(c)).toMatchObject({ busy: true, fileIds: [] });
    c = chipReducer(c, { type: "done", key: "a", file: ref("file_1") });
    expect(chipSummary(c)).toEqual({ busy: false, blocked: false, fileIds: ["file_1"] });
  });

  it("fails with a retry, then uploads again", () => {
    let c = chipReducer([], { type: "add", files: [f("a")] });
    c = chipReducer(chipReducer(c, { type: "start", key: "a" }), { type: "fail", key: "a", error: LIMIT_WORDS.network });
    expect(c[0]).toMatchObject({ status: "error", retryable: true });
    expect(chipSummary(c).blocked).toBe(true);
    c = chipReducer(c, { type: "retry", key: "a" });
    expect(c[0]!.status).toBe("queued");
  });

  it("rejects files over the limits before uploading", () => {
    const big = f("big", FILE_LIMITS.maxFileBytes + 1);
    const many = Array.from({ length: FILE_LIMITS.maxFilesPerMessage + 1 }, (_, i) => f(`n${i}`));
    const c = chipReducer([], { type: "add", files: [big, ...many] });
    expect(c[0]).toMatchObject({ status: "error", error: "Too large. 25 MB max.", retryable: false });
    expect(c.filter((x) => x.status === "queued")).toHaveLength(FILE_LIMITS.maxFilesPerMessage);
    expect(c.at(-1)).toMatchObject({ status: "error", error: LIMIT_WORDS.tooMany });
    // A limit error can't be retried; removing it unblocks sending.
    expect(chipReducer(c, { type: "retry", key: "big" })[0]!.status).toBe("error");
    expect(chipSummary(chipReducer(chipReducer(c, { type: "remove", key: "big" }), { type: "remove", key: "n10" })).blocked).toBe(false);
  });
});
