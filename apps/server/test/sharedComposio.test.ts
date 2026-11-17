// Shared Composio project: the host scopes every call to the person and only the shipped connector
// gets the server's key. fetch is stubbed: no network.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedPackages } from "@innbot/connectors";
import { initDb } from "../src/db/client";
import { env } from "../src/env";
import { runConnectorTool, saveDraft } from "../src/services/connectors";
import { composioUserId, scopeComposioRequest } from "../src/services/sharedComposio";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

const pkg = seedPackages().find((p) => p.manifest.name === "composio")!;
const seen: { url: string; key: string | null }[] = [];
const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
  seen.push({ url: String(url), key: new Headers(init?.headers).get("x-api-key") });
  return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } });
});

beforeAll(async () => {
  await initDb({ url: "memory://" });
  vi.stubGlobal("fetch", fetchMock);
  env.composioApiKey = "ak_server_key_for_tests_0001";
});
afterAll(() => {
  env.composioApiKey = "";
  vi.unstubAllGlobals();
});

describe("shared composio project", () => {
  const uid = "innbot_abc";
  it("forces every call onto the person's Composio user and refuses other endpoints", () => {
    const exec = scopeComposioRequest({ method: "POST", url: "https://backend.composio.dev/api/v3.1/tools/execute/GMAIL_SEND", body: JSON.stringify({ user_id: "someone_else", connected_account_id: "ca_x", arguments: {} }) }, uid);
    expect(JSON.parse(exec.body!)).toEqual({ user_id: uid, arguments: {} });
    const list = scopeComposioRequest({ method: "GET", url: "https://backend.composio.dev/api/v3.1/connected_accounts?user_ids=someone_else" }, uid);
    expect(new URL(list.url).searchParams.getAll("user_ids")).toEqual([uid]);
    for (const [method, path] of [["DELETE", "/connected_accounts/ca_x"], ["GET", "/connected_accounts/ca_x"], ["POST", "/connected_accounts"]] as const) {
      expect(() => scopeComposioRequest({ method, url: `https://backend.composio.dev/api/v3.1${path}` }, uid)).toThrow("shared Composio");
    }
  });

  it("the shipped connector runs on the server's key as this person; an edited copy gets no key", async () => {
    const { packageId, validation } = await saveDraft("new", pkg.manifest, pkg.files, null);
    const res = await runConnectorTool({ packageId: packageId!, hash: validation.hash!, tool: "list_connections", input: {}, mode: "call" });
    expect(res.ok).toBe(true);
    expect(seen.at(-1)!.key).toBe("ak_server_key_for_tests_0001");
    expect(new URL(seen.at(-1)!.url).searchParams.get("user_ids")).toBe(composioUserId("ws_local", "usr_local"));

    const edited = await saveDraft(packageId!, pkg.manifest, { ...pkg.files, "tools/list_connections.lua": pkg.files["tools/list_connections.lua"]! + "\n-- edited" }, null);
    const calls = seen.length;
    const res2 = await runConnectorTool({ packageId: packageId!, hash: edited.validation.hash!, tool: "list_connections", input: {}, mode: "call" });
    expect(res2.ok).toBe(false);
    expect(seen.length).toBe(calls);
  });
});
