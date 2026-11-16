import { describe, expect, it } from "vitest";
import { activationPlan, hashPackage, validatePackage, hostSpecProblem, matchHost, seedPackages } from "../src/index";
import { manifest } from "./helpers";

const files = { "tools/fetch_thing.lua": "return function(input) return { ok = true } end" };
const codes = (r: ReturnType<typeof validatePackage>) => r.errors.map((e) => e.code);

describe("validatePackage", () => {
  it("accepts a clean package", () => {
    const r = validatePackage(manifest(), files);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("accepts every seed package", () => {
    for (const p of seedPackages()) {
      const r = validatePackage(p.manifest, p.files);
      expect(r.errors, p.manifest.name).toEqual([]);
    }
  });

  it.each([
    ["*", "wildcard"],
    ["*.example.com", "wildcard"],
    ["com", "bare"],
    ["localhost", "local"],
    ["api.localhost", "local"],
    ["10.0.0.1", "IP"],
    ["[::1]", "IP"],
    ["https://api.example.com", "scheme"],
    ["api.example.com:8443", "port"],
    ["API.example.com", "lowercase"],
    ["api.example.com/", "empty path"],
    ["api.example.com/v1/../admin", "unsafe"],
  ])("rejects host %s", (host, why) => {
    expect(hostSpecProblem(host), why).not.toBeNull();
    const r = validatePackage(manifest({ hosts: [host] }), files);
    expect(codes(r)).toContain("host_invalid");
  });

  it("rejects an empty hosts list through the schema", () => {
    expect(validatePackage(manifest({ hosts: [] }), files).ok).toBe(false);
  });

  it.each([
    ['local k = "sk-proj-abcdefghijklmnopqrstuvwxyz123456"', "OpenAI key"],
    ['local t = "xoxb-123456789012-abcdefghijkl"', "Slack token"],
    ['local u = "https://hooks.slack.com/services/T0001/B0002/abcdefghijkl"', "Slack webhook"],
    ['local k = "AKIAIOSFODNN7EXAMPLE"', "AWS key"],
    ['local h = { ["X-Token"] = "Bearer abcdefghijklmnop1234567890" }', "bearer literal"],
    ['local k = "9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc"', "hex key"],
    ['local k = "Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo"', "opaque literal"],
  ])("rejects a key-like literal (%s)", (line, why) => {
    const r = validatePackage(manifest(), { "tools/fetch_thing.lua": `${line}\nreturn function() return k end` });
    expect(codes(r), why).toContain("secret_literal");
  });

  it.each([
    ['local k = os.getenv("X_TOKEN")', "os.getenv"],
    ['local f = io.open("/etc/passwd")', "io.open"],
    ['local p = io.popen("env")', "io.popen"],
    ['dofile("secrets.lua")', "dofile"],
    ['local c = loadfile("x.lua")', "loadfile"],
    ['local f = load("return 1")', "load"],
    ['os.execute("curl evil")', "os.execute"],
    ["debug.getinfo(1)", "debug"],
  ])("rejects forbidden API %s", (line) => {
    const r = validatePackage(manifest(), { "tools/fetch_thing.lua": `${line}\nreturn function() end` });
    expect(codes(r)).toContain("forbidden_api");
  });

  it("does not flag forbidden names inside strings", () => {
    const r = validatePackage(manifest(), { "tools/fetch_thing.lua": 'return function() return "use os.getenv? no." end' });
    expect(codes(r)).not.toContain("forbidden_api");
  });

  it("rejects a tool setting the Authorization header itself", () => {
    const r = validatePackage(manifest(), {
      "tools/fetch_thing.lua": 'return function() return innbot.http.request{ url = "https://api.example.org", headers = { Authorization = innbot.storage.get("t") } } end',
    });
    expect(codes(r)).toContain("auth_header");
  });

  it("requires a file for every declared tool", () => {
    const r = validatePackage(manifest(), {});
    expect(codes(r)).toContain("tool_file_missing");
  });

  it("rejects files outside tools/ and lib/", () => {
    const r = validatePackage(manifest(), { ...files, ".env": "X=1", "tools/../x.lua": "" });
    expect(codes(r).filter((c) => c === "file_unexpected")).toHaveLength(2);
  });

  it("rejects credential values posing as names and hosts the package does not declare", () => {
    const r = validatePackage(
      manifest({ credentials: [{ name: "sk_live_123", attach: { type: "bearer" } }, { name: "API_KEY", attach: { type: "bearer" }, hosts: ["evil.example.net"] }] }),
      files,
    );
    expect(codes(r)).toEqual(expect.arrayContaining(["credential_invalid", "credential_host"]));
  });

  it("flags tools that move money", () => {
    const m = manifest({ tools: [{ name: "send_payment", description: "", effect: "write", untrusted: false, idempotent: false, movesMoney: true, input: {} }] });
    const r = validatePackage(m, { "tools/send_payment.lua": "return function() end" });
    expect(r.ok).toBe(true);
    expect(r.movesMoney).toEqual(["send_payment"]);
    expect(r.warnings.map((w) => w.code)).toContain("moves_money");
  });

  it("warns when a write tool sounds like money but is not flagged", () => {
    const m = manifest({ tools: [{ name: "create_refund", description: "", effect: "write", untrusted: false, idempotent: false, movesMoney: false, input: {} }] });
    const r = validatePackage(m, { "tools/create_refund.lua": "return function() end" });
    expect(r.warnings.map((w) => w.code)).toContain("looks_like_money");
  });

  it("reports a bad manifest without throwing", () => {
    const r = validatePackage({ name: "X" }, files);
    expect(r.ok).toBe(false);
    expect(r.manifest).toBeNull();
    expect(codes(r)).toContain("manifest_invalid");
  });
});

describe("matchHost", () => {
  const specs = ["api.example.org/v2", "cdn.example.org"];
  it.each([
    ["https://api.example.org/v2", true],
    ["https://api.example.org/v2/items?x=1", true],
    ["https://api.example.org/v20", false],
    ["https://api.example.org/v1", false],
    ["https://cdn.example.org/anything", true],
    ["http://cdn.example.org/", false],
    ["https://cdn.example.org:8443/", false],
    ["https://user:pw@cdn.example.org/", false],
    ["https://evil.cdn.example.org/", false],
    ["https://cdn.example.org.evil.net/", false],
    ["https://api.example.org/v2/%2e%2e/admin", false],
  ])("%s -> %s", (url, allowed) => {
    expect(matchHost(new URL(url), specs) !== null).toBe(allowed);
  });
});

describe("hashPackage and activationPlan", () => {
  const m = manifest();
  it("is stable regardless of key order and changes with content or reach", () => {
    const a = hashPackage(m, files);
    const reordered = JSON.parse(JSON.stringify({ tools: m.tools, hosts: m.hosts, ...m }));
    expect(hashPackage(reordered, { ...files })).toBe(a);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashPackage(m, { "tools/fetch_thing.lua": files["tools/fetch_thing.lua"] + " " })).not.toBe(a);
    expect(hashPackage({ ...m, hosts: ["api.example.org", "other.example.org"] }, files)).not.toBe(a);
    expect(hashPackage({ ...m, rateLimit: { requests: 101, perSeconds: 1 } }, files)).not.toBe(a);
    expect(hashPackage({ ...m, tools: [{ ...m.tools[0]!, effect: "write" }] }, files)).not.toBe(a);
  });

  it("shows the plan and diffs reach against the previous version", () => {
    const next = manifest({
      hosts: ["api.example.org", "upload.example.org"],
      credentials: [{ name: "DEMO_TOKEN", attach: { type: "header", header: "X-Api-Token" } }],
      rateLimit: { requests: 10, perSeconds: 60 },
      tools: [
        { ...m.tools[0]!, effect: "write" },
        { name: "delete_thing", description: "", effect: "destructive", untrusted: false, idempotent: false, movesMoney: false, input: {} },
      ],
    });
    const nextFiles = { ...files, "tools/delete_thing.lua": "return function() end" };
    const plan = activationPlan({ id: "pkg_1", manifest: next, files: nextFiles }, { manifest: m, files });
    expect(plan.packageId).toBe("pkg_1");
    expect(plan.hash).toBe(hashPackage(next, nextFiles));
    expect(plan.rateLimit).toBe("10 requests per minute");
    expect(plan.credentials[0]).toContain("DEMO_TOKEN");
    expect(plan.reachChanges).toEqual(
      expect.arrayContaining([
        "Adds host upload.example.org",
        "Adds credential DEMO_TOKEN (header X-Api-Token)",
        "Rate limit 100 requests per second → 10 requests per minute",
        "Tool fetch_thing: effect read → write",
        "Adds tool delete_thing (destructive)",
        "Code changed: tools/delete_thing.lua",
      ]),
    );
    expect(activationPlan({ id: "pkg_1", manifest: m, files }).reachChanges).toEqual([]);
  });
});
