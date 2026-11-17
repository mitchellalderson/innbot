// "Connect <app>?" offers (offer_connection): when an agent can't reach a service, the user gets a
// dismissible card with a way in instead of a dead end. The host picks the route, not the model.
import { and, eq } from "drizzle-orm";
import type { ConnectionOffer } from "@innbot/shared";
import { db, schema } from "../db/client";
import { inWs, tenant } from "../db/scope";
import { HttpError } from "../api/http";
import { inputHash } from "../lib/approvals";
import { newId, truncate } from "../lib/ids";
import { appendLedger } from "../lib/ledger";
import { me } from "../lib/tenant";
import { createPost } from "./channels";
import { getPackageRow, getVersion } from "./connectors";
import { startAgentWork } from "./dispatch";

const offers = schema.connectionOffers;
type Row = typeof offers.$inferSelect;

/** "Google Sheets" → "googlesheets": one offer per app, however it's written. Also a Composio toolkit guess. */
export const appKey = (app: string) => app.toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]/g, "");

/** Pure: Composio's sign-in when the agent has Composio, otherwise a connector draft. */
export const pickRoute = (agentConnectors: string[]): "composio" | "build" => (agentConnectors.includes("composio") ? "composio" : "build");

export const toConnectionOffer = (r: Row): ConnectionOffer => ({
  id: r.id,
  app: r.app,
  reason: r.reason,
  agentId: r.agentId,
  channelId: r.channelId,
  route: r.route,
  status: r.status,
  choice: r.choice,
  createdAt: r.createdAt.toISOString(),
});

export interface OfferInput {
  app: string;
  reason: string;
  agentId: string;
  agentName: string;
  channelId: string;
  conversationId: string;
  runId: string;
  agentConnectors: string[];
}

/** Posts the card, once per app per conversation. Null when this app was already offered here. */
export const offerConnection = async (o: OfferInput): Promise<Row | null> => {
  const app = o.app.trim().slice(0, 60);
  const key = appKey(app);
  if (!key) return null;
  const [row] = await db()
    .insert(offers)
    .values({
      ...tenant(),
      id: newId("cof"),
      userId: me(),
      agentId: o.agentId,
      channelId: o.channelId,
      conversationId: o.conversationId,
      runId: o.runId,
      app,
      appKey: key,
      reason: truncate(o.reason.trim(), 300),
      route: pickRoute(o.agentConnectors),
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return null;
  const post = await createPost({
    channelId: o.channelId,
    conversationId: o.conversationId,
    kind: "system",
    text: `Connect ${app}?`,
    authorAgentId: o.agentId,
    attachments: [{ type: "connection_offer", offerId: row.id }],
    runId: o.runId,
  });
  await db().update(offers).set({ postId: post.id }).where(inWs(offers, eq(offers.id, row.id)));
  return row;
};

const offerRow = async (id: string) => {
  const [r] = await db().select().from(offers).where(inWs(offers, and(eq(offers.id, id), eq(offers.userId, me()))));
  if (!r) throw new HttpError(404, "not_found", "Offer not found.");
  return r;
};

export const getConnectionOffer = async (id: string) => toConnectionOffer(await offerRow(id));

/** What the agent is asked to do when the user says yes. Host-written, so it's not untrusted text. */
export const acceptText = (app: string, choice: "composio" | "build") =>
  choice === "composio"
    ? `Yes, connect ${app}. Call connector_call with package "composio", tool "connect_app" and input {"toolkit": "${appKey(app)}"} so I get a sign-in card. If Composio doesn't know that toolkit, find the right one with search_tools and try once more; if it doesn't cover ${app}, say so and offer to build a connector.`
    : `Yes, build a connector for ${app}. Draft it with connector_draft (prefer OAuth sign-in, else an API key), ask me for any key with request_secret, test it with connector_test, then show me the activation card.`;

/**
 * The user's answer. Composio and "build" go back to the agent in the same conversation; "mcp"
 * just records the choice (the app opens MCP servers). Answering twice returns the first answer.
 */
export const answerConnectionOffer = async (id: string, choice: "composio" | "mcp" | "build" | "dismiss"): Promise<ConnectionOffer> => {
  const r = await offerRow(id);
  if (r.status !== "offered") return toConnectionOffer(r);
  if (choice === "composio" && r.route !== "composio") throw new HttpError(400, "bad_request", "Composio isn't set up for this agent.");
  const [u] = await db()
    .update(offers)
    .set(choice === "dismiss" ? { status: "dismissed" } : { status: "accepted", choice })
    .where(inWs(offers, and(eq(offers.id, id), eq(offers.status, "offered"))))
    .returning();
  if (!u) return toConnectionOffer(await offerRow(id));
  if (choice === "dismiss") return toConnectionOffer(u);
  await appendLedger({ kind: "connection", summary: `Chose to connect ${r.app} (${choice})`, actor: "user", ref: { type: "connection_offer", id }, data: { choice } });
  if (choice === "composio") await preApproveConnect(r);
  if (choice === "composio" || choice === "build") {
    await startAgentWork({
      agentId: r.agentId,
      channelId: r.channelId,
      conversationId: r.conversationId,
      text: acceptText(r.app, choice),
      postId: null,
      from: "user",
      fromAgentId: null,
      tainted: false,
      hops: 0,
      eventId: `connect-${id}`,
    });
  }
  return toConnectionOffer(u);
};

/**
 * Clicking "Connect with Composio" is the user's yes to that one sign-in link, so the matching
 * connect_app call doesn't ask again in this conversation. Exactly that input, nothing wider.
 */
const preApproveConnect = async (r: Row) => {
  const pkg = await getPackageRow("composio");
  if (!pkg?.activeHash) return;
  const v = await getVersion(pkg.id, pkg.activeHash);
  await db().insert(schema.grants).values({
    ...tenant(),
    grantedByUserId: me(),
    id: newId("grt"),
    scope: "conversation",
    scopeRef: r.conversationId,
    agentId: r.agentId,
    tool: "connector_call",
    account: "default",
    host: v?.manifest.hosts[0] ?? null,
    inputHash: inputHash({ package: "composio", tool: "connect_app", input: { toolkit: appKey(r.app) } }),
  });
};
