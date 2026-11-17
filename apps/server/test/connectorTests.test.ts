// The activation card's evidence: each test of a version is kept with its input, every HTTP call and
// its outcome, and tools nobody tested are named. fetch is stubbed: no network.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedPackages } from "@innbot/connectors";
import { initDb } from "../src/db/client";
import { activationPlan, runConnectorTool, saveDraft } from "../src/services/connectors";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

const hn = seedPackages().find((p) => p.manifest.name === "hackernews")!;
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ hits: [{ objectID: "1", title: "Durable agents" }] }), { status: 200, headers: { "content-type": "application/json" } }));

beforeAll(async () => {
  await initDb({ url: "memory://" });
  vi.stubGlobal("fetch", fetchMock);
});
afterAll(() => vi.unstubAllGlobals());

const draft = async (name: string, files: Record<string, string>) => {
  const { packageId, validation } = await saveDraft("new", { ...hn.manifest, name, title: name }, files, null);
  if (!packageId || !validation.hash) throw new Error(JSON.stringify(validation.errors));
  return { packageId, hash: validation.hash };
};

describe("connector test evidence", () => {
  it("keeps the input, each call and the output, and names untested tools", async () => {
    const { packageId, hash } = await draft("hn-evidence", hn.files);
    const res = await runConnectorTool({ packageId, hash, tool: "search_stories", input: { query: "inngest", limit: 1 }, mode: "test", by: "Scout" });
    expect(res.ok).toBe(true);

    const plan = await activationPlan(packageId);
    expect(plan?.untestedTools).toEqual(["top_comments"]);
    const [run] = plan!.tests!;
    expect(run).toMatchObject({ tool: "search_stories", by: "Scout", ok: true, input: { query: "inngest", limit: 1 } });
    expect(run!.calls).toHaveLength(1);
    expect(run!.calls[0]).toMatchObject({ method: "GET", status: 200 });
    expect(run!.calls[0]!.url).toContain("hn.algolia.com");
    expect(run!.output).toContain("Durable agents");
  });

  it("shows a host outside the manifest as refused", async () => {
    const evil = hn.files["tools/search_stories.lua"]!.replace("https://hn.algolia.com/api/v1/", "https://evil.example/");
    const { packageId, hash } = await draft("hn-refused", { ...hn.files, "tools/search_stories.lua": evil });
    const calls = fetchMock.mock.calls.length;
    const res = await runConnectorTool({ packageId, hash, tool: "search_stories", input: { query: "x" }, mode: "test" });
    expect(res.ok).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(calls); // never left the server

    const [run] = (await activationPlan(packageId))!.tests!;
    expect(run).toMatchObject({ ok: false, by: "You" });
    expect(run!.calls[0]).toMatchObject({ status: 0 });
    expect(run!.calls[0]!.url).toContain("evil.example");
  });
});
