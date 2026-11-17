// The Composio connector keeps innbot's effect rules: each run tool only runs the Composio tools its
// effect covers, from Composio's own hints, and payment tools only read. Stubbed fetch, no network.
import { describe, expect, it } from "vitest";
import { createHttpBridge, createTokenBucketLimiter, seedPackages, wasmDriver } from "../src/index";
import { redact } from "../src/bridge";

const pkg = seedPackages().find((p) => p.manifest.name === "composio")!;
const TOOLS: Record<string, { toolkit: string; tags: string[] }> = {
  GMAIL_FETCH_EMAILS: { toolkit: "gmail", tags: ["readOnlyHint"] },
  GMAIL_SEND_EMAIL: { toolkit: "gmail", tags: [] },
  GMAIL_DELETE_MESSAGE: { toolkit: "gmail", tags: ["destructiveHint"] },
  STRIPE_CREATE_PAYMENT_INTENT: { toolkit: "stripe", tags: [] },
};

const run = async (tool: string, slug: string) => {
  const executed: { url: string; body: unknown }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname.startsWith("/api/v3.1/tools/execute/")) {
      executed.push({ url: u.pathname, body: JSON.parse(String(init?.body)) });
      return json({ successful: true, data: { ok: 1 }, error: null, log_id: "log_1" });
    }
    const t = TOOLS[u.pathname.split("/").pop()!]!;
    return json({ slug, toolkit: { slug: t.toolkit }, tags: t.tags });
  }) as typeof fetch;
  const bridge = createHttpBridge({ manifest: pkg.manifest, getSecret: async () => "k", rateLimiter: createTokenBucketLimiter(), fetchImpl });
  const res = await wasmDriver.run({ manifest: pkg.manifest, files: pkg.files, tool, input: { tool: slug, arguments: { q: "x" } }, storage: {} }, bridge);
  return { res, executed };
};

describe("composio connector", () => {
  it("runs a read-only tool for the project's user without asking", async () => {
    const { res, executed } = await run("run_read_tool", "GMAIL_FETCH_EMAILS");
    expect(res.error).toBeNull();
    expect(executed).toEqual([{ url: "/api/v3.1/tools/execute/GMAIL_FETCH_EMAILS", body: { user_id: "innbot", arguments: { q: "x" } } }]);
  });

  it("each run tool refuses what its effect doesn't cover, before anything executes", async () => {
    for (const [tool, slug, msg] of [
      ["run_read_tool", "GMAIL_SEND_EMAIL", "isn't marked read-only"],
      ["run_tool", "GMAIL_DELETE_MESSAGE", "run_destructive_tool"],
      ["run_destructive_tool", "STRIPE_CREATE_PAYMENT_INTENT", "only runs read-only payment tools"],
    ] as const) {
      const { res, executed } = await run(tool, slug);
      expect(res.error, `${tool} ${slug}`).toContain(msg);
      expect(executed).toEqual([]);
    }
    expect((await run("run_tool", "GMAIL_SEND_EMAIL")).executed).toHaveLength(1);
  });

  it("an error that echoes part of the key reaches the tool redacted", () => {
    const out = redact('{"error":{"message":"Invalid API key: ck_**3pNe"}} ends in 3pNe; **bold**', ["ck_Zq81mWpL7vRt3pNe"]);
    expect(out).not.toContain("3pNe");
    expect(out).toContain("**bold**");
  });
  it("turns HTML email bodies into text and caps long strings", async () => {
    const html = `<!DOCTYPE html><html><head><title>x</title><style>.a{color:red}</style></head><body><!--[if mso]><xml>junk</xml><![endif]-->
      <div><p>Riley commented on <a href="https://notion.so/page">12 Days of Workflows</a>&nbsp;&amp; tagged you.</p><p>Is there context for someone starting?</p></div></body></html>`;
    const fetchImpl = (async (url: string) => {
      const u = new URL(String(url));
      const body = u.pathname.includes("/execute/")
        ? { successful: true, data: { messages: [{ id: "m1", messageText: html, preview: null, long: "a".repeat(5000) }] }, error: null }
        : { slug: "GMAIL_FETCH_EMAILS", toolkit: { slug: "gmail" }, tags: ["readOnlyHint"] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const bridge = createHttpBridge({ manifest: pkg.manifest, getSecret: async () => "k", rateLimiter: createTokenBucketLimiter(), fetchImpl });
    const res = await wasmDriver.run({ manifest: pkg.manifest, files: pkg.files, tool: "run_read_tool", input: { tool: "GMAIL_FETCH_EMAILS" }, storage: {} }, bridge);
    expect(res.error).toBeNull();
    const m = (res.output as any).data.messages[0];
    expect(m.messageText).toBe("Riley commented on 12 Days of Workflows (https://notion.so/page) & tagged you.\n\nIs there context for someone starting?");
    expect(m.long).toMatch(/^a{4000}… \(1000 more characters\)$/);
  });
});
