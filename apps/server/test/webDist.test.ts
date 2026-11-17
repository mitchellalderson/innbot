// The server serves the built web app: client routes get index.html, hashed assets are cached for
// good, and /api/* is never touched.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

const dir = mkdtempSync(join(tmpdir(), "innbot-web-"));
writeFileSync(join(dir, "index.html"), "<!doctype html><title>innbot</title>");
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "assets", "a.js"), "console.log(1)");
const app = createApp({ authMode: "none", webDist: dir });

describe("web build", () => {
  it("serves index.html for client routes, uncached", async () => {
    const res = await app.request("/some/route");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.text()).toContain("<title>innbot</title>");
  });

  it("never caches index.html at /", async () => {
    expect((await app.request("/")).headers.get("cache-control")).toBe("no-cache");
  });

  it("caches hashed assets for good", async () => {
    const res = await app.request("/assets/a.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("immutable");
  });

  it("leaves /api alone", async () => {
    expect(await (await app.request("/api/health")).json()).toEqual({ ok: true });
    const missing = await app.request("/api/nope");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});
