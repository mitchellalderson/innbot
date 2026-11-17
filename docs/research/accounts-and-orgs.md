# User accounts and organisations with Clerk

Research note, 2026-11-16. Not built. Clerk is decided; this covers how to use it without breaking the spec's rules (§1).

## Decisions

- **Tenant = workspace.** A Clerk org maps to one workspace, and each user without an org gets a personal workspace. Every table gets `orgId`, which holds *our* workspace id, never a Clerk id. Clerk ids map through `workspaces` and `users` tables.
- **Authorisation reads the session token on each request.** Webhooks only sync display data (names, avatars, memberships).
- **Isolation lives in the service layer** through a mandatory `tenantDb(actor)` helper. Postgres RLS comes in phase 3, as a backstop.
- **Runs act for one human, the initiator.** That is the human whose message (or routine) started the chain. Credentials, autonomy, approvals and spend all follow the initiator. An agent owner's credentials are used for someone else only when the owner has lent that specific credential.

## 1. Clerk integration

| Side | Package (latest on npm) | Use |
|---|---|---|
| Web | `@clerk/react@^6` (`@clerk/clerk-react` is deprecated) | `<ClerkProvider>`, `<Show when="signed-in">`, `<SignIn>`, `<UserButton>`, `<OrganizationSwitcher>`, `useAuth().getToken()` |
| Server | `@clerk/backend@^3` | `authenticateRequest()` in our own ~40-line Hono middleware; `verifyWebhook` from `@clerk/backend/webhooks` |

**Middleware** (`apps/server/src/lib/auth.ts`):

1. Call `authenticateRequest(req, { jwtKey, authorizedParties })`. Passing `jwtKey` makes verification networkless.
2. Read the v2 claims: `sub`, and `o.id`, `o.rol` and `o.per` when an org is active.
3. Upsert the user and workspace just in time (JIT), and cache them.
4. Set `c.var.actor = { userId, orgId, role, perms }`. `orgId` is the org's workspace, or the user's personal workspace when no org is active.

**Web:** `lib/api.ts` adds `Authorization: Bearer ${await getToken()}` to each request.

**SSE:** the `/api/stream` request uses fetch-based SSE carrying the same header. It reconnects with a fresh token, because session tokens are short-lived.

**Inngest events:** `MessageEventData` gains `actor: { orgId, initiatorUserId }` (an additive contract change). The server sets it, never the client. Every function loads state through `tenantDb(event.data.actor)`. Child runs, delegates and wakes copy the parent's `actor`.

**Local mode:**
- `AUTH_MODE=none` is the default when no Clerk keys are set. The middleware injects `{ userId: "usr_local", orgId: "ws_local", role: "owner" }`, and the web skips `ClerkProvider` when `VITE_AUTH=none`.
- The server refuses `none` unless it is bound to loopback.
- Clerk needs internet even on localhost (dev instances use Clerk's hosted Frontend API), and production instances need a domain you own with DNS records. An offline Mac app therefore uses `none`.

**Pricing (orgs):** every plan includes 100 monthly retained orgs (MROs) per app, 20 members per org, and the Admin and Member roles plus custom permissions. Custom roles and unlimited members need the B2B add-on, at $100 a month. Hobby is free; Pro is $25 a month. The roles doc says custom permissions also need the add-on in production, which conflicts with the pricing page, so confirm before phase 3.

## 2. Tenancy

- **Personal workspaces.** Turn on Clerk's "Allow personal accounts". It has been off by default since 2025-08, and its default forces every user into an org. When no org is active, the request uses the user's personal workspace.
- **Every table gets `orgId`.** It goes first in each composite index, and existing unique keys become per org. For example, agent `slug` becomes `(orgId, slug)` and `settings` becomes `(orgId)`.
- **Some tables also get an owner column:**

| Table | Owner column |
|---|---|
| `agents`, `routines`, `secrets`, `connections`, `files`, `docs`, `channels` (topic) | `ownerUserId` |
| `conversations` | `userId` (DM and Home only) |
| `memories` | `userId` (user profile, per-user agent memory) |
| `approvals`, `outbox`, `secretRequests`, `runs` | `initiatorUserId` |
| `grants` | `grantedByUserId` |
| `spend` | `userId` |

New tables:
- `users`
- `workspaces`
- `memberships` (a cache)
- `agentAccess`
- `channelReads`
- `notifications`

**RLS vs service layer.** Inngest functions run outside any request, and PGlite has a single role, so the service layer is the primary guard:
- `tenantDb(actor)` is the only exported DB handle.
- A test fails any query on a tenant table that has no `orgId` predicate.
- Phase 3 adds RLS on hosted Postgres (`SET LOCAL app.org_id` per transaction) as defence in depth.

## 3. Agent ownership and sharing

**Who can do what.** Sharing is stored in `agentAccess(agentId, principal user|org, level use|edit)`.

| Who | Can |
|---|---|
| Owner | Everything. Only the owner can share, lend credentials or delete. |
| Shared users (edit) | Use the agent and change its config. A config change makes a new frozen version, recorded in the ledger. |
| Shared users (use) | Talk to it, @mention it, delegate to it. |
| Org admin | See all agents. Disable, never edit. |

**When B talks to A's shared agent:**

| Concern | Whose |
|---|---|
| Persona, model, tools | The agent's (A's config) |
| Autonomy | The lowest of: the org setting, the agent's ceiling, and B's own ceiling |
| Secrets and connections | **B's.** A's are used only if A has lent that credential to this agent. Lending is per credential, shown on approval cards ("uses Alice's X account"), and ledgered. Writes through a lent credential need A's approval or A's standing grant. |
| Connectors | Those active for the agent **and** available to B |
| Memory | See §4 |
| Spend | B's, which also counts toward the org cap and an optional per-agent cap set by A |

**Delegation and hand-offs:**
- The effective roster is the agent's `canHandTo` list intersected with the agents the initiator can use.
- A delegate runs with the initiator's `actor`, under the lower of the two ceilings.
- Credentials lent to the caller agent do **not** pass to the delegate.

**Routines:**
- A routine has an `ownerUserId` and runs as that user.
- It pauses if the owner loses use of the agent, or leaves the org.

## 4. Memory

- **User profile:** one per user per workspace. It is injected only into runs that user starts.
- **Agent profile:** a single shared note, edited by edit-level users.
- **Agent memory:** two pools.
  - **Per user:** saved by default in B's runs and recalled only in B's runs.
  - **Shared:** saved in the owner's runs, or when an edit-level user promotes an entry, and visible to every user of the agent.
- **Leakage risks:**
  - A's private facts recalled to B through shared memory or the agent profile.
  - Channel threads that mix users.
  - Memory poisoning: B saves an instruction that A's runs later trust.
  - Rule: entries written in runs not started by the owner are marked unverified and taint the run that reads them.
  - The memory UI shows who wrote each entry.

## 5. Channels with people and agents

- **Membership:** `channelMembers(channelId, kind user|agent, memberId, role)`.
- **Home and DMs are per user.** Home is private. A DM is keyed by (agent, user), so B gets their own DM with A's agent.
- **Topic channels are shared.** There is one conversation per agent per topic channel. Its catch-up digest names each human: `Alice: …`.

**Who answers:**
- `@agent` wakes that agent, but only if the poster can use it.
- `@person` notifies that person and wakes nothing.
- A post with no mention wakes the lead only while the channel has one human member. With two or more humans the default becomes mentions-only, behind a "Lead answers everything" toggle.

**Wake rules:**
- The existing per-channel caps stay: 2 hops and 6 agent-started runs an hour.
- New: a per-user run cap per hour.
- The hop counter resets on each human post.
- A run woken by another agent keeps the original initiator.

**Unread and notifications:**
- `channelReads(userId, channelId, lastReadPostId)` replaces `channels.lastReadPostId`. Unread is per user, not per device.
- `notifications` are per user: mentions, approvals for you, DM replies and routine results.

**Approvals.** "The user" is the run's initiator, or for a routine its owner. The card sits in the channel where the work is, and every member sees it.

| Who | Can |
|---|---|
| Initiator | Approve or deny |
| Lender, for writes through a lent credential | Approve as well |
| Org admins | Deny, not approve |

Grants are bound to (approver, agent, tool), so they never cover another initiator.

**Taint.** Posts by authenticated org members do not taint, which avoids approval fatigue, but they are framed as attributed context: only the initiator's message is the task. Guest posts, and files from anyone, taint.

## 6. Files in S3

- **Key layout:** `orgs/<orgId>/users/<userId>/<sha256>`. Our ids, not Clerk ids.
- **Dedupe is per (org, user) only.** Global dedupe would let anyone probe whether a file exists.
- **Download:** `GET /files/:id/content` checks access, then redirects to a presigned URL that lives about 60 seconds. Access is granted if any of these holds:
  - The caller owns the file.
  - The file is attached to a post in a channel where the caller is a member. Posting a file in a shared channel shares it with current and future members of that channel.
  - The caller is the initiator of the run that produced it.
- **Agents read a file only if the initiator could read it.**
- This replaces `.data/files/<sha256>` in `file-uploads.md`.

## 7. Secrets, connectors, OAuth

- **Secrets and OAuth connections are per user.** Admins can add org secrets with an allow-list of agents. Resolution order:
  1. The initiator's own.
  2. The org's, if allowed for this agent.
  3. The owner's, if lent.
- **Redaction** covers every secret value in the org, not just the initiator's.
- **Connectors are per org.** Activation approves a content hash:
  - Any user can activate a connector for their own agents.
  - Activating it org-wide needs `org:connectors:activate` (admin).
  - A hash change asks again at the same level.

## 8. Ledger

- New columns: `orgId`, `actorUserId` (who did it), `initiatorUserId` (on whose behalf) and `agentId`.
- There is one hash chain per org, with sequence numbers per org, so each org can verify its own chain alone.
- Old entries are never rewritten, which would break the hashes. Migration appends one `workspace.claimed` entry that maps `actor:"user"` to the claiming user.

## 9. Realtime

- **Topics:**
  - `org:<orgId>:user:<userId>` carries notifications, approvals for you, and DMs.
  - `org:<orgId>:channel:<channelId>` carries posts and run activity.
- **Tokens:** a server route (`POST /api/realtime/token`) checks membership, then calls `getClientSubscriptionToken({ channel, topics })`. The web refetches through a token factory on every reconnect.
- **Today's SSE bus:** entries are tagged `{ orgId, channelId?, userId? }` and filtered by the actor's memberships.

## 10. Migration

1. Add `orgId`, owner and initiator columns. Backfill `ws_local` and `usr_local`.
2. On the first Clerk sign-in, offer "Claim existing data". It sets `workspaces.ws_local.personalUserId` and `users.usr_local.clerkUserId`. No data is rewritten.
3. Write the ledger claim entry.
4. Claiming happens once only. Moving that data into an org is a separate, explicit transfer handled by an admin.

## 11. Phased plan

| Phase | Scope | Effort |
|---|---|---|
| 1 | Clerk on web and server, `AUTH_MODE=none`, `users` and `workspaces` (JIT plus webhooks when deployed), `orgId` and owner columns, `tenantDb`, per-user Home, DMs and memory profile, per-user secrets, scoped SSE, per-org ledger, migration | ~2 weeks |
| 2 | `agentAccess`, credential lending, initiator-based runs, people in channels, mentions, `channelReads`, notifications, approver rules, S3 files with ACL, per-user spend | ~3 weeks |
| 3 | Custom permissions (`org:agents:share`, `org:connectors:activate`, `org:secrets:manage`), admin console, RLS, invitations UI (`<OrganizationProfile>`), audit filters by user | ~1.5 weeks |

**Spec behaviour that changes:**
- §2.2–2.3: channels, mentions and wake rules.
- §2.4: delegation roster.
- §2.6 and §10: approver.
- §2.7: taint from people.
- §4: routine owner.
- §5.2: memory scopes.
- §5.4: secrets.
- §5.5: ledger, Tasks and spend become per user.
- §10.4: unread becomes per user.
- §3.3: connector activation levels.

## 12. Open questions

1. Can a "use" sharer see the agent's config and persona, or only talk to it?
2. Should credential lending exist in v1, or should B always bring their own keys?
3. Should model provider keys be per org (billed to the org) or per user?
4. Mentions-only by default in channels with several people: is that right?
5. Do posts from other members ever taint, for example in channels that include guests?
6. Can org admins read members' DMs and private agents for compliance?
7. When someone leaves, do their agents, routines and files transfer to an admin or get archived?
8. Should we budget the B2B add-on, given the 20-member cap and that custom roles need it?

## Sources

- React quickstart: https://clerk.com/docs/react/getting-started/quickstart
- OrganizationSwitcher: https://clerk.com/docs/react/reference/components/organization/organization-switcher
- `@clerk/hono` README: https://cdn.jsdelivr.net/npm/@clerk/hono/README.md
- `@hono/clerk-auth` deprecation: https://cdn.jsdelivr.net/npm/@hono/clerk-auth@3.1.1/CHANGELOG.md
- authenticateRequest: https://clerk.com/docs/reference/backend/authenticate-request
- Session tokens (v2 `o` claim): https://clerk.com/docs/guides/sessions/session-tokens
- Roles and permissions: https://clerk.com/docs/guides/organizations/control-access/roles-and-permissions
- Organizations, configure (personal accounts): https://clerk.com/docs/guides/organizations/configure
- Personal accounts off by default: https://clerk.com/changelog/2025-08-22-personal-accounts-disabled
- Syncing with webhooks: https://clerk.com/docs/guides/development/webhooks/syncing
- Webhooks overview: https://clerk.com/docs/reference/webhooks
- Deploy to production (domain, keys): https://clerk.com/docs/guides/development/deployment/production
- Pricing: https://clerk.com/pricing
- Inngest Realtime subscription tokens: https://www.inngest.com/docs/features/realtime/subscription-tokens
