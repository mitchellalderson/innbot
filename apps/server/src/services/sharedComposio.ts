// A shared Composio project (hosted installs): the server holds one Composio project key
// (COMPOSIO_API_KEY in its environment) and each person is their own Composio user, so a new customer
// connects Gmail with one sign-in card and never sees Composio. Without the key, everyone brings their
// own (a per-person secret) and nothing here applies.
//
// The host, not the Lua, decides whose apps a call reaches: every request is rewritten to the
// person's Composio user id, only the endpoints the built-in connector uses are allowed, and anything
// that could name another account is removed. The key only attaches to the shipped connector version.
import { createHash } from "node:crypto";
import type { BridgeRequest } from "@innbot/connectors";
import { env } from "../env";

export const COMPOSIO_KEY_NAME = "COMPOSIO_API_KEY";
export const sharedComposioOn = () => !!env.composioApiKey;

/** Anonymous and stable: Composio can't map it back to a person, and it never changes for them. */
export const composioUserId = (orgId: string, userId: string) =>
  `innbot_${createHash("sha256").update(`${env.secretsKey}:composio:${orgId}:${userId}`).digest("hex").slice(0, 24)}`;

const ALLOWED: [string, RegExp][] = [
  ["GET", /^\/tools$/],
  ["GET", /^\/tools\/[A-Za-z0-9_]+$/],
  ["POST", /^\/tools\/execute\/[A-Za-z0-9_]+$/],
  ["GET", /^\/connected_accounts$/],
  ["POST", /^\/connected_accounts\/link$/],
  ["GET", /^\/auth_configs$/],
  ["POST", /^\/auth_configs$/],
];
// Body fields that could point a call at someone else's connection or credentials.
const FOREIGN = ["connected_account_id", "entity_id", "custom_auth_params", "custom_connection_data"];

/** Rewrites one Composio request to act only for this person. Throws on anything else. */
export const scopeComposioRequest = (req: BridgeRequest, uid: string): BridgeRequest => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/v3(\.1)?/, "");
  if (!ALLOWED.some(([m, re]) => m === req.method && re.test(path))) {
    throw new Error(`${req.method} ${path} isn't available with this server's shared Composio project.`);
  }
  if (path === "/connected_accounts") {
    url.searchParams.delete("connected_account_ids");
    url.searchParams.set("user_ids", uid);
  }
  let body = req.body;
  if (req.method === "POST" && (path.startsWith("/tools/execute/") || path === "/connected_accounts/link")) {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    } catch {
      throw new Error("Composio request body must be JSON.");
    }
    for (const k of FOREIGN) delete parsed[k];
    parsed.user_id = uid;
    body = JSON.stringify(parsed);
  }
  return { ...req, url: url.toString(), body };
};
