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
  /**
   * A learned grant ("Always allow this" after repeated one-time approvals) covers a target, not one
   * input: the same connector tool, MCP tool, or built-in on the same channel or host. Null otherwise.
   */
  target?: string | null;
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
  /** What the call acts on, from `approvalTarget`. Null: never learned. */
  target?: string | null;
  /** The run belongs to a routine: nobody is watching, so nothing is learned from it. */
  fromRoutine?: boolean;
  /** One-time approvals of this agent, tool and target in the learning window. */
  recentOnce?: number;
}

/** Approving the same target once this many times within the window offers "Always allow this". */
export const LEARN_AFTER = 3;
export const LEARN_WINDOW_MS = 14 * 24 * 3600_000;

/**
 * What a gated call acts on, for learning from approvals. Connector and MCP tools set it in their
 * gate; a built-in learns only when it names a host or a channel. Null means it's never learned.
 */
export const approvalTarget = (tool: string, input: unknown, info: { target?: string | null; host?: string | null }): string | null => {
  if (info.target) return info.target;
  if (info.host) return `${tool}@host:${info.host}`;
  const i = (input ?? {}) as Record<string, unknown>;
  const ch = typeof i.channel === "string" ? i.channel : typeof i.channelId === "string" ? i.channelId : null;
  // "#Marketing" and "marketing" are the same channel.
  return ch ? `${tool}@channel:${ch.trim().toLowerCase().replace(/^#/, "")}` : null;
};

/** Pure: whether this request may offer the learned "Always allow this". */
export const offersLearnedAlways = (req: ApprovalRequest) =>
  req.effect === "write" &&
  !req.movesMoney &&
  !req.tainted &&
  !req.fromRoutine &&
  !req.alwaysAsk &&
  !!req.target &&
  (req.recentOnce ?? 0) >= LEARN_AFTER;

export type ApprovalDecision =
  | { action: "allow"; reason: string }
  | { action: "refuse"; reason: string }
  | { action: "ask"; reason: string; allowedScopes: ApprovalScope[]; taintNote: string | null; suggestAlways?: boolean };

export const inputHash = (input: unknown) => sha256(canonical(input ?? null));

/**
 * A grant covers exactly what was shown: the same tool, host, account and input. A learned grant
 * covers the same tool, host, account and target, whatever the input.
 */
export const grantCovers = (g: GrantRow, req: ApprovalRequest) =>
  !g.revoked &&
  g.agentId === req.agentId &&
  g.tool === req.tool &&
  (g.account ?? null) === (req.account ?? null) &&
  (g.host ?? null) === (req.host ?? null) &&
  (g.target ? g.scope === "always" && g.target === (req.target ?? null) : g.inputHash === inputHash(req.input)) &&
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
  // A learned grant is the user's own "always" for this target, so it holds at ask first too.
  if (grants.some((g) => grantCovers(g, req) && (!!g.target || atLeast(req.autonomy, "code")))) {
    return { action: "allow", reason: "You allowed this earlier." };
  }
  const suggestAlways = offersLearnedAlways(req);
  if (req.autonomy === "ask_first") {
    return { action: "ask", reason: "Autonomy is set to ask first.", allowedScopes: suggestAlways ? ["once", "always"] : ["once"], taintNote: null, suggestAlways };
  }
  return {
    action: "ask",
    reason: "Writes ask unless you allow them.",
    allowedScopes: ["once", "run", "conversation", "always"],
    taintNote: null,
    suggestAlways,
  };
};
