// The approval and grant decision (spec §3.4, §2.7). Pure: the caller loads grants and settings.
import { AUTONOMY_ORDER, type ApprovalScope, type Autonomy, type Effect } from "@innbot/shared";
import { canonical, sha256 } from "./crypto";

export interface GrantRow {
  scope: "run" | "conversation" | "always";
  scopeRef: string | null;
  agentId: string;
  tool: string;
  account: string | null;
  host: string | null;
  inputHash: string;
  revoked: boolean;
}

export interface ApprovalRequest {
  tool: string;
  effect: Effect;
  movesMoney: boolean;
  autonomy: Autonomy;
  tainted: boolean;
  agentId: string;
  runId: string;
  conversationId: string;
  account: string | null;
  host: string | null;
  input: unknown;
  /** Asks every time, once only, whatever the autonomy or grants (e.g. an agent adding an MCP server, §3.5). */
  alwaysAsk?: boolean;
}

export type ApprovalDecision =
  | { action: "allow"; reason: string }
  | { action: "refuse"; reason: string }
  | { action: "ask"; reason: string; allowedScopes: ApprovalScope[]; taintNote: string | null };

export const inputHash = (input: unknown) => sha256(canonical(input ?? null));

/** A grant covers exactly what was shown: the same tool, host, account and input. */
export const grantCovers = (g: GrantRow, req: ApprovalRequest) =>
  !g.revoked &&
  g.agentId === req.agentId &&
  g.tool === req.tool &&
  (g.account ?? null) === (req.account ?? null) &&
  (g.host ?? null) === (req.host ?? null) &&
  g.inputHash === inputHash(req.input) &&
  (g.scope === "always" ||
    (g.scope === "run" && g.scopeRef === req.runId) ||
    (g.scope === "conversation" && g.scopeRef === req.conversationId));

const atLeast = (a: Autonomy, b: Autonomy) => AUTONOMY_ORDER.indexOf(a) >= AUTONOMY_ORDER.indexOf(b);

export const decideApproval = (req: ApprovalRequest, grants: GrantRow[]): ApprovalDecision => {
  if (req.movesMoney) return { action: "refuse", reason: "Tools that move money or place trades are refused." };
  if (req.effect === "read") return { action: "allow", reason: "Reads never ask." };
  if (req.autonomy === "read_only") return { action: "refuse", reason: "This run is read only." };
  if (req.alwaysAsk) return { action: "ask", reason: "This always asks.", allowedScopes: ["once"], taintNote: req.tainted ? "This run read untrusted content." : null };

  const taintNote = req.tainted
    ? "This run read untrusted content, so only a one-time approval is offered."
    : null;

  if (req.effect === "destructive") {
    return {
      action: "ask",
      reason: "Destructive actions ask every time.",
      allowedScopes: req.tainted ? ["once"] : ["once", "run", "conversation"],
      taintNote,
    };
  }

  // write
  if (req.tainted) return { action: "ask", reason: "The run read untrusted content.", allowedScopes: ["once"], taintNote };
  if (req.autonomy === "full") return { action: "allow", reason: "Full autonomy." };
  if (atLeast(req.autonomy, "code") && grants.some((g) => grantCovers(g, req))) {
    return { action: "allow", reason: "You allowed this earlier." };
  }
  if (req.autonomy === "ask_first") {
    return { action: "ask", reason: "Autonomy is set to ask first.", allowedScopes: ["once"], taintNote: null };
  }
  return {
    action: "ask",
    reason: "Writes ask unless you allow them.",
    allowedScopes: ["once", "run", "conversation", "always"],
    taintNote: null,
  };
};
