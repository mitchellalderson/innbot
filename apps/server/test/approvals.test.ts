import { describe, expect, it } from "vitest";
import { decideApproval, inputHash, type ApprovalRequest, type GrantRow } from "../src/lib/approvals";

const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  tool: "create_routine",
  effect: "write",
  movesMoney: false,
  autonomy: "mostly",
  tainted: false,
  agentId: "a1",
  runId: "r1",
  conversationId: "c1",
  account: null,
  host: null,
  input: { name: "x" },
  ...over,
});
const grant = (over: Partial<GrantRow> = {}): GrantRow => ({
  scope: "always",
  scopeRef: null,
  agentId: "a1",
  tool: "create_routine",
  account: null,
  host: null,
  inputHash: inputHash({ name: "x" }),
  revoked: false,
  ...over,
});

describe("approval decision", () => {
  it("reads never ask", () => expect(decideApproval(req({ effect: "read" }), []).action).toBe("allow"));
  it("money-moving tools are refused at every level", () => {
    expect(decideApproval(req({ movesMoney: true, autonomy: "full", effect: "read" }), []).action).toBe("refuse");
  });
  it("read only refuses writes", () => expect(decideApproval(req({ autonomy: "read_only" }), []).action).toBe("refuse"));
  it("writes ask with every scope by default", () => {
    const d = decideApproval(req(), []);
    expect(d).toMatchObject({ action: "ask", allowedScopes: ["once", "run", "conversation", "always"] });
  });
  it("a matching standing grant allows", () => {
    expect(decideApproval(req(), [grant()]).action).toBe("allow");
    expect(decideApproval(req(), [grant({ scope: "run", scopeRef: "r1" })]).action).toBe("allow");
    expect(decideApproval(req(), [grant({ scope: "conversation", scopeRef: "c1" })]).action).toBe("allow");
  });
  it("a grant covers exactly what was shown", () => {
    expect(decideApproval(req({ input: { name: "y" } }), [grant()]).action).toBe("ask");
    expect(decideApproval(req({ account: "work" }), [grant()]).action).toBe("ask");
    expect(decideApproval(req({ host: "api.x.com" }), [grant()]).action).toBe("ask");
    expect(decideApproval(req({ tool: "other" }), [grant()]).action).toBe("ask");
    expect(decideApproval(req(), [grant({ scope: "run", scopeRef: "r2" })]).action).toBe("ask");
    expect(decideApproval(req(), [grant({ revoked: true })]).action).toBe("ask");
    expect(decideApproval(req({ agentId: "a2" }), [grant()]).action).toBe("ask");
  });
  it("tainted runs ignore grants and offer only once", () => {
    const d = decideApproval(req({ tainted: true }), [grant()]);
    expect(d).toMatchObject({ action: "ask", allowedScopes: ["once"] });
    if (d.action === "ask") expect(d.taintNote).toBeTruthy();
  });
  it("destructive asks every time and never offers always", () => {
    const d = decideApproval(req({ effect: "destructive", autonomy: "full" }), [grant()]);
    expect(d).toMatchObject({ action: "ask", allowedScopes: ["once", "run", "conversation"] });
  });
  it("full autonomy allows writes; ask first asks despite grants", () => {
    expect(decideApproval(req({ autonomy: "full" }), []).action).toBe("allow");
    expect(decideApproval(req({ autonomy: "ask_first" }), [grant()])).toMatchObject({ action: "ask", allowedScopes: ["once"] });
  });
});
