// Auto-join by email domain: who qualifies, and that the Clerk webhook joins only on user.created.
// A fake verifier and a fake joiner stand in for Clerk: no network.
import { describe, expect, it, vi } from "vitest";
import { webhooksApi } from "../src/api/webhooks";
import { autoJoinTarget } from "../src/services/autoJoin";

vi.mock("../src/services/accounts", () => ({ syncUser: vi.fn(async () => {}), syncOrg: vi.fn(async () => {}), memberLeft: vi.fn(async () => {}) }));

const cfg = { orgId: "org_inngest", domains: ["inngest.com"] };
const user = (email: string, status = "verified") => ({ id: "user_1", email_addresses: [{ id: "e1", email_address: email, verification: { status } }] });

describe("auto-join", () => {
  it("joins only a verified email at an allowed domain", () => {
    expect(autoJoinTarget(user("ada@inngest.com"), cfg)).toBe("org_inngest");
    expect(autoJoinTarget(user("Ada@INNGEST.com"), cfg)).toBe("org_inngest");
    expect(autoJoinTarget(user("ada@inngest.com", "unverified"), cfg)).toBeNull();
    expect(autoJoinTarget(user("ada@example.com"), cfg)).toBeNull();
    expect(autoJoinTarget(user("ada@evil-inngest.com"), cfg)).toBeNull();
    expect(autoJoinTarget(user("ada@inngest.com"), null)).toBeNull();
  });

  it("joins from the webhook on user.created only, and answers 500 when the join fails", async () => {
    const join = vi.fn(async () => {});
    const post = (type: string, j = join) =>
      webhooksApi(async () => ({ type, data: user("ada@inngest.com") }), { cfg, join: j }).request("/webhooks/clerk", { method: "POST", body: "{}" });
    expect((await post("user.created")).status).toBe(200);
    expect((await post("user.updated")).status).toBe(200);
    expect(join.mock.calls).toEqual([["org_inngest", "user_1"]]);
    const failing = vi.fn(async () => {
      throw new Error("Clerk is down");
    });
    expect((await post("user.created", failing)).status).toBe(500);
  });
});
