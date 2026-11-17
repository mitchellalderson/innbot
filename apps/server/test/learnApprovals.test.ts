import { describe, expect, it } from "vitest";
import { approvalTarget, decideApproval, LEARN_AFTER, type ApprovalRequest, type GrantRow } from "../src/lib/approvals";
import { describeTarget } from "../src/services/grants";

const T = "connector:slack/post_message";
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  tool: "connector_call",
  effect: "write",
  movesMoney: false,
  autonomy: "ask_first",
  tainted: false,
  agentId: "a1",
  runId: "r1",
  conversationId: "c1",
  account: "default",
  host: "slack.com",
  input: { package: "slack", tool: "post_message", input: { text: "hi" } },
  target: T,
  recentOnce: LEARN_AFTER,
  ...over,
});
const learnedGrant = (over: Partial<GrantRow> = {}): GrantRow => ({
  scope: "always",
  scopeRef: null,
  agentId: "a1",
  tool: "connector_call",
  account: "default",
  host: "slack.com",
  inputHash: "",
  revoked: false,
  target: T,
  ...over,
});

describe("learning from approvals", () => {
  it("offers Always allow after 3 one-time approvals, even at ask first", () => {
    const d = decideApproval(req(), []);
    expect(d).toMatchObject({ action: "ask", suggestAlways: true, allowedScopes: ["once", "always"] });
    expect(decideApproval(req({ recentOnce: 2 }), [])).toMatchObject({ suggestAlways: false, allowedScopes: ["once"] });
  });
  it("never offers it for destructive, money, tainted, routine or always-ask calls", () => {
    for (const over of [{ effect: "destructive" as const }, { tainted: true }, { fromRoutine: true }, { alwaysAsk: true }, { target: null }]) {
      const d = decideApproval(req(over), []);
      expect(d.action).toBe("ask");
      expect(d.action === "ask" && d.suggestAlways).toBeFalsy();
      if (over.tainted) expect(d.action === "ask" && d.allowedScopes).toEqual(["once"]);
    }
    expect(decideApproval(req({ movesMoney: true }), []).action).toBe("refuse");
  });
  it("a learned grant covers any input to its target, and nothing else", () => {
    expect(decideApproval(req({ input: { other: 1 } }), [learnedGrant()]).action).toBe("allow");
    expect(decideApproval(req({ target: "connector:slack/delete_message" }), [learnedGrant()]).action).toBe("ask");
    expect(decideApproval(req({ agentId: "a2" }), [learnedGrant()]).action).toBe("ask");
    expect(decideApproval(req(), [learnedGrant({ revoked: true })]).action).toBe("ask");
  });
  it("a learned grant never lets tainted or destructive calls through", () => {
    expect(decideApproval(req({ tainted: true }), [learnedGrant()]).action).toBe("ask");
    expect(decideApproval(req({ effect: "destructive" }), [learnedGrant()]).action).toBe("ask");
  });
  it("targets: connector and MCP from the gate, built-ins by host or channel only", () => {
    expect(approvalTarget("connector_call", {}, { target: T })).toBe(T);
    expect(approvalTarget("web_post", {}, { host: "api.x.com" })).toBe("web_post@host:api.x.com");
    expect(approvalTarget("update_channel", { channel: "#Marketing" }, {})).toBe("update_channel@channel:marketing");
    expect(describeTarget("update_channel@channel:marketing")).toBe("update_channel · #marketing");
    expect(approvalTarget("create_agent", { name: "x" }, {})).toBeNull();
    expect(describeTarget(T)).toBe("slack.post_message");
    expect(describeTarget("mcp:linear/create_issue")).toBe("linear · create_issue");
  });
});
