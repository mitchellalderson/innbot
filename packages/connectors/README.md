# @innbot/connectors

Lua connector runtime: validation (`src/validate.ts`), the host HTTP bridge that attaches credentials
(`src/bridge.ts`), the Lua harness, and the WASM and Inngest Sandbox drivers. The contract is in
`src/types.ts`.

## Seeds

`seedPackages()` returns every seed below. The server installs missing ones as drafts, and each needs
its own activation. Each seed lives in `src/seed/<dir>/`:
- `tools/*.lua`
- optional `lib/*.lua`
- `fixtures.json`: recorded calls for its main read tool, so it replays offline

Manifests and examples are grouped by kind:

| Group file | Seeds |
| --- | --- |
| `index.ts` | the originals: hackernews, reddit (shelved), rss, x-search, webhook-poster |
| `social.ts` | linkedin, bluesky, mastodon, youtube, meta, threads |
| `crm.ts` | attio, hubspot, clay |
| `analytics.ts` | hex, google-analytics, search-console, ahrefs, airtable |
| `content.ts` | buffer, notion, webflow, mailchimp |
| `team.ts` | slack, discord, github, producthunt, devto |

Each manifest cites the API docs it was written against.

**Pasted tokens.** These seeds need a user OAuth token that connectors can't fetch yet, so the user
pastes one:
- `linkedin`
- `meta`
- `threads`
- `google-analytics`
- `search-console`
- the `create_post` tool on `x-search`

Their descriptions say so ("sign-in isn't supported yet").

**Bluesky** is read-only. Posting needs an app-password session exchange, which connectors don't
support yet.

**Template seeds.** For `rss`, `mastodon` and `mailchimp` the host depends on the user:
- rss: the feed's host. Use `rssPackage({ hosts })`.
- mastodon: the instance.
- mailchimp: the API key's data centre.

For mastodon and mailchimp, `templatePackage(name, host)` sets the manifest host and `lib/config.lua`
together.

## Fixtures

Fixtures are written by hand from each provider's documented response shapes, in
`scripts/crafted.ts` and `scripts/crafted-pool.ts`. They are then captured through the real bridge so
the request keys match:

```bash
pnpm dlx tsx scripts/record-seeds.ts attio hubspot
```

Only Hacker News and RSS touch the real network, and only when you re-record them. No real API is
called with a key.
