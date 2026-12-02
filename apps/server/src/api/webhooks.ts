// POST /api/webhooks/clerk: display data, auto-join by email domain, and leaving members (docs/research/accounts-and-orgs.md §1).
// Authorisation never depends on it (every request reads the token), so it is optional: with no
// CLERK_WEBHOOK_SIGNING_SECRET it answers 404 and nothing breaks. Verified with Svix signatures.
import { verifyWebhook } from "@clerk/backend/webhooks";
import { Hono } from "hono";
import { env } from "../env";
import { memberLeft, syncOrg, syncUser } from "../services/accounts";
import { autoJoinConfig, autoJoinTarget, clerkJoiner, type AutoJoinConfig, type JoinOrg } from "../services/autoJoin";

type Verify = (req: Request) => Promise<{ type: string; data: Record<string, unknown> }>;

const clerkVerify: Verify = async (req) => (await verifyWebhook(req, { signingSecret: env.clerkWebhookSecret })) as never;

export const webhooksApi = (
  verify: Verify | null = env.clerkWebhookSecret ? clerkVerify : null,
  autoJoin: { cfg: AutoJoinConfig | null; join: JoinOrg | null } = { cfg: autoJoinConfig(), join: clerkJoiner() },
) =>
  new Hono().post("/webhooks/clerk", async (c) => {
    if (!verify) return c.json({ error: { code: "not_found", message: "Webhooks are off." } }, 404);
    let evt: Awaited<ReturnType<Verify>>;
    try {
      evt = await verify(c.req.raw);
    } catch {
      return c.json({ error: { code: "bad_signature", message: "Bad signature." } }, 400);
    }
    const d = evt.data as Record<string, any>;
    switch (evt.type) {
      case "user.created":
      case "user.updated": {
        const primary = (d.email_addresses as { id: string; email_address: string }[] | undefined)?.find((e) => e.id === d.primary_email_address_id);
        const name = [d.first_name, d.last_name].filter(Boolean).join(" ") || d.username || null;
        await syncUser(String(d.id), { email: primary?.email_address ?? null, name, imageUrl: d.image_url ?? null });
        const org = evt.type === "user.created" ? autoJoinTarget(d, autoJoin.cfg) : null;
        // A failure answers 500 so Clerk retries; a retry that finds them already a member is fine.
        if (org && autoJoin.join) await autoJoin.join(org, String(d.id));
        break;
      }
      case "organization.created":
      case "organization.updated":
        await syncOrg(String(d.id), String(d.name ?? "Workspace"));
        break;
      case "organizationMembership.deleted":
        await memberLeft(String(d.organization?.id), String(d.public_user_data?.user_id));
        break;
    }
    return c.json({ ok: true });
  });
