# innbot: how it works and why

innbot is a workspace where you and a team of AI agents work together. It is built on
**Inngest Agents** (durable agents), **Inngest Sandboxes** (isolated machines for code) and
**Inngest Realtime** (live updates). This doc covers what it can do, how the pieces fit, and why
we made the choices we did. The product spec it rebuilds is `inngest-rebuild-feature-spec.md`.

## Talking points at a glance

- **No agent loop of our own.** Every run, model call and tool call is a durable Inngest step: kill
  the server mid-run and it picks up where it stopped.
- **The host decides, not the model.** Effects, approvals, taint, write-only secrets and money
  limits are all code. Agents can't talk their way past them.
- **Agents build their own tools, safely.** Lua connectors run in Inngest Sandboxes; credentials
  are attached outside the sandbox and never reach the code, the model or the logs.
- **Hundreds of apps on day one.** A built-in Composio connector, with one sign-in card per app and
  no keys to find on a hosted install.
- **A team that runs itself.** Agents reply when a message fits their role, follow up on what they
  promised, keep their routines healthy and tidy their own memory, all as cards you can dismiss.
- **The right model for each job.** Decision models answer "who replies?" in 0.3s instead of
  2.6s, at a fraction of the cost. Prompt caching makes follow-ups about 13× cheaper.
- **Built on Inngest end to end:** Agents, Connect, Realtime and Sandboxes.

## The shape of it

```
 Browser (React)  ──REST──▶  Hono API  ──▶  Postgres (all state)
        ▲                       │
        │ Realtime              │ events
        │                       ▼
 Inngest Realtime ◀──publish── Inngest Connect worker ──▶ Inngest Sandboxes (Lua connectors)
                                │                          │
                                └── models (OpenRouter, Anthropic, OpenAI) ◀── host-side HTTP bridge
```

- **The server owns all state.** The app holds nothing: close the window mid-run and the work
  carries on; reopen it and everything is where it was.
- **Every agent run is an Inngest function.** Each model call and tool call is a durable step, so a
  crash or deploy never repeats a finished step, and a run picks up where it stopped.
- **Connect, not a public endpoint.** The server opens an outbound connection to Inngest
  (`inngest/connect`). Nothing has to be exposed to the internet, and it works the same on a laptop
  and in the cloud.
- **Realtime for the UI.** Every change (a post, a run phase, streaming text, an approval) is
  published to an Inngest Realtime channel scoped to the workspace. The browser subscribes with a
  short-lived token.

## Durable agents on Inngest Agents

- **One agent definition, many agents.** Users create agents at runtime, so innbot defines a single
  Inngest agent (`worker`) whose model, system prompt and tools are resolved per run from the
  agent's saved config. A run freezes the config version it started with; edits apply to the next
  run.
- **A conversation is a thread.** One Inngest thread per agent per channel holds the history.
  Sending while an agent works lands in its inbox and reaches the very next model call: you can
  correct it mid-task without stopping it.
- **Long conversations stay usable.** Near a model's real context window (per model, not a fixed
  number) older turns are summarised. New topic starts a fresh thread with a short carry-over:
  what was discussed, what's still open, the last two exchanges.
- **Threads end after a week of quiet.** Inngest ends an idle thread after a week; the next message
  starts a new one with a recap of the latest posts. A thread that grows past 2 MiB drops its oldest
  messages (the SDK does this; it keeps pending messages, the latest context and summaries).
- **Sessions follow your day.** Home and DMs start a fresh session after a long break or on a new
  day, carrying over a short summary.
- **Nothing is dropped.** A message that arrives in a thread's last moment is redelivered to a new
  run instead of sitting in a queue.
- **Stop really stops.** Stop cancels the Inngest runs themselves (the run and everything it
  started), and a stopped run can never flip back to running. Any step it was in the middle of is
  marked interrupted, so no timer keeps counting; the server also closes leftovers at startup.

**Why:** we didn't want to write an agent loop, retries, resumability or a job queue. Inngest gives
all of that, plus a trace of every step for free.

## Agents working together

The default agent is the **Chief of Staff**. It plans, hands work to specialists and brings back
one answer. Agents have five ways to work together, each for a different job:

| Tool | Use it when | What the caller gets |
|---|---|---|
| `delegate` | A specialist should do the work | A report (capped), in the same turn |
| `delegate_team` | A question spans 2–3 teammates' lanes | Every report, worked on in parallel, sharing one budget |
| `spawn_subagents` | Independent pieces in parallel | One report per child, within a shared budget |
| `brief_team` | Everyone needs to know a decision | Nothing to wait for; each agent reads it next run |
| @mention | Ask someone in a conversation | Their answer, as a "Message from …" card |
| `create_routine` | Something should keep happening | A routine owned by the right agent |

- **Every agent works in its own chat.** Ask Analyst from Scout's chat and Analyst works in its
  own DM; Scout's chat shows "Sent to Analyst" and later a "Message from Analyst" card. Nothing
  spills into someone else's conversation.
- **The agent picked in a channel leads.** Routing picks one agent; if the question spans lanes
  ("which segments care about sandboxes?" needs listening, competitor research and audience work),
  that agent hands the other parts to the teammates in the channel with one `delegate_team` call.
  They work in parallel while it does its own part, and it posts one answer that credits each:
  "Handed to Scout and Researcher", then a combined reply about a minute later. Simple questions
  stay with one agent, so you don't pay for three runs to answer something small.
- **Each agent spends its own context.** A hand-off runs on the delegate's own thread; the caller
  gets the brief and the report, not the delegate's tool output. Fan-out reports share a 24k
  budget so twelve sub-agents can't flood the caller; `read_report` fetches the rest on demand.
- **Proactive briefing.** When you set direction, the Chief checks what's planned and briefs the
  affected agents in the same turn ("Messaged Analyst, Scout, Strategist"). Any agent tells its
  teammates when you change a plan that affects them.
- **Sub-agents can ask.** A sub-agent that needs a decision asks the agent that started it and
  waits (`step.waitForEvent`), instead of guessing or stopping.
- **When a hand-off doesn't finish,** the caller is told why (you pressed Stop, or the error), what
  the child got done, and what to do: after a stop it asks you; after a failure it tries once
  differently or explains.
- **Agents can look at their own work.** `inspect_work` shows what a run did step by step, timings,
  failures, hand-offs, models and spend, plus Inngest's own status. Ask "why was that slow?" and
  the agent answers from the record instead of guessing.
- **Managing the team from chat.** The Chief can create, edit and delete agents, channels and
  routines. A new agent writes its starting role from its name and refines it as you talk.

### Who replies in a channel

Topic channels feel alive: agents chime in when a message fits their role, without being tagged.

- **One relevance call per message.** When you post without an @mention, one decision-model call
  (`decide()`, see [Decision models](#decision-models-faster-and-cheaper-wherever-a-choice-is-enough))
  chooses between the member agents and "none", with a probability for each. The "why" in
  "Sent to @x (why)" is the start of that agent's description.
  - **What it's given:** the message, plus each member's name and one line about what it does.
  - **When it runs:** it's bounded (8 s timeout, 3 s for the Decisions API before the fast-model
    fallback) and skipped when only the lead could answer.
  - **Fallback:** if it fails or fits nobody, the lead answers.
  - **While it runs:** the channel's activity line says "Choosing who replies…".
- **One line per agent, not its persona.** The check gets the agent's short description. Without
  one, it gets a one-line summary of the role, made by the fast model when the role is saved and
  stored on the agent (`agents.role_summary`), never per message. The role itself is the full
  persona prompt, and its greetings and rules ("Greet the user warmly…") led to wrong picks. The
  Chief of Staff is marked as the chief, picked only for planning or cross-team asks.
- **Fast by design.** Measured with 8 realistic messages against the #marketing team: from 2.6 s p50
  and 3–4 of 8 right (a chat call reading persona prompts) to 0.33 s and 8 of 8 right with the
  decision model. When the fast model has to answer instead, reasoning is off
  (`oneShot({ reasoning: false })`) and the answer is capped at 200 tokens: about 1.2 s.
- **The host picks, not the model.** `lib/routing.ts` turns the scores into replies, per channel:
  - **One agent** (default): the most relevant replies; ties go to the lead.
  - **Every relevant agent**: each relevant one replies, at most 3 per message.
- **Per agent: "Reply when relevant"** (default on). Turn it off and the agent replies only when
  @mentioned. It isn't offered to the relevance call and isn't the fallback, even as lead.
- **@mentions and quotes always win.** A tagged or quoted agent replies regardless.
- **You see who was picked.** A quiet "Sent to @analyst (conversion numbers)" line, unless only the
  lead replied; the activity lines show who's working.
- **Two or more people in a channel:** agents answer only when @mentioned, and no relevance call is
  made. Agents shouldn't talk over a conversation between people.

The reply mode is stored in the channel's `let_agents_decide` column (true = every relevant agent),
and `Channel.replyMode` exposes it; `letAgentsDecide` stays in the API for older clients.

**A reply rule per channel.** Channel settings take an optional rule in plain English, e.g. "Reply
to bug reports and anything mentioning a competitor" (`channels.reply_rule`, `Channel.replyRule`).

- It's an extra yes/no question in the same relevance call: does the message meet the rule? If not,
  nobody is picked.
- With a rule, the call runs even when only the lead could answer.
- A message outside the rule gets no reply, and a quiet line says so: "No reply: outside this
  channel's reply rule."
- @mentions and quotes still always get a reply.
- If the call fails, the lead answers, as without a rule.

**Limits that keep it safe:** at most 2 agent-to-agent hops from your message, a cap on
agent-started runs per hour, one level of sub-agents, and reach that only narrows: a delegate,
sub-agent or new agent never gets a higher autonomy ceiling, a tool or a connector its creator
doesn't have.

## The safety model

The rule: **the host decides, not the model.** Everything below is enforced in code outside the
model.

- **Every tool has an effect.** Reads never ask. Writes ask unless you granted them (once, for this
  run, this conversation, or always). Destructive actions ask every time. Anything that moves money
  is refused outright.
- **Approvals sit with the work.** The card appears in the conversation where the work is, with a
  pointer in Home. A write nobody answers within 2 minutes goes to the outbox instead of failing;
  approve it later and it runs exactly once.
- **Taint.** A run that reads untrusted content (web text, connector output, uploaded files, event
  payloads) is marked for the rest of the run. Its writes always ask and "always allow" isn't
  offered. Taint travels: a post written by a tainted run carries a shield, and reading it taints
  the reader.
  - **Deliberate exceptions**, to avoid approval fatigue: the structured web reader (`web_read`
    returns headings, tables and links via a separate tool-less model, so it doesn't taint), memory
    saves (stored as unverified), doc updates (versions marked unverified) and coordination
    between agents.
- **Secrets are write-only.** You paste a key into a private card; agents only learn "set" or
  "skipped". Values are encrypted at rest and bound to their workspace, owner and name, so a copied
  row won't decrypt. They're redacted from logs, tool results and reports.
  - **Fixing a bad key is a card too.** When a service rejects a stored key, the agent asks again
    with `request_secret(replace: true)`: the card says it replaces the saved value, and skipping
    keeps the old one. Nobody gets sent to a settings page.
  - **Redaction catches echoes, not just exact values.** Services often repeat part of a key back:
    Composio's error said "Invalid API key: ck_\*\*3pNe", and an agent told the user "it ends in
    3pNe". Redaction now also removes masked keys and a secret's first or last characters, in the
    server and in the connector bridge, so the model learns nothing about a key, not even its last
    four characters.
- **Per user.** Model keys, secrets, spend, memory about you, files and unread state belong to each
  person. Runs act for whoever started them.

**Learning from approvals.** Approve the same write with "Allow once" three times within 14 days
and the next card offers **Always allow this** up front, even at "ask first". "The same write"
means the same agent, the same tool and the same target:

- a connector's package and tool (`connector:slack/post_message`);
- an MCP server and tool (`mcp:linear/create_issue`);
- a built-in on the same host or channel.

Built-ins that name neither are never learned. The host counts the one-time approvals
(`approvals.target`) and decides, in `decideApproval`. It never offers this for destructive tools,
money tools, tainted runs (only "once" is offered there) or routine runs.

Choosing it stores a grant that covers that target with any input (`grants.target`). Everything
else still applies: destructive actions and tainted runs ask whatever is granted, and money is
refused. Settings › Autonomy & safety › Always allowed lists every "always" grant, and you can
revoke any of them (`GET /api/grants`, `POST /api/grants/:id/revoke`).

**Why:** the biggest lesson from the original app was that approval fatigue is real. So the model
is: fewer things ask, the ones that do are scoped and batched, and the dangerous edges (untrusted
content, credentials, money) are closed by code, not by prompts.

## Connectors: agents build their own tools

A connector is a small **Lua package**: a manifest plus one file per tool. 29 ship built in (Hacker
News, X, LinkedIn, Bluesky, YouTube, Meta, Attio, HubSpot, Clay, Hex, Buffer, Notion, Slack,
Google Analytics, Composio and more). An agent can write a new one for any API, test it and put it
to use in the same conversation.

**Composio: hundreds of apps without writing a connector.** The built-in Composio connector reaches
every app Composio supports (Gmail, Slack, Linear, Salesforce …) with one key. Composio holds each
app's sign-in; an agent finds a tool with `search_tools`, gets the user a sign-in link with
`connect_app`, and runs the tool. It's an ordinary Lua connector, so it runs in a sandbox behind the
bridge like every other, and our effect rules still apply. Composio tags each tool with hints, and
the connector checks them before running anything:

- `run_read_tool` never asks, and only runs tools Composio marks read-only;
- `run_tool` asks first, and refuses tools that delete;
- `run_destructive_tool` asks every time;
- payment toolkits (Stripe, PayPal …) only read.

Composio's hints are best effort. A tool wrongly marked read-only would run without asking, the
same trust we give MCP servers' own hints. New agents, Chiefs included, reach every connector,
Composio among them.

**A shared Composio project for hosted installs.** Set `COMPOSIO_API_KEY` on the server and nobody
needs a Composio account: "connect my Gmail" is one sign-in card. Each person is their own Composio
user, under an anonymous ID (a salted hash of their workspace and user), so connected apps stay
theirs. The server, not the Lua, enforces that:

- every call is rewritten to the person's ID;
- only the endpoints the connector uses are allowed;
- anything that could name another account is removed;
- the server's key attaches only to the exact Composio connector innbot ships, so an edited or
  agent-written copy can't borrow it.

Without the server key, each person brings their own Composio key.

**The manifest declares everything up front:**

- the exact hosts it may call (no wildcards; every request and redirect is checked);
- the credentials it uses, by name, and how each is attached (header, bearer, query, basic, app-only
  OAuth, or OAuth sign-in);
- a rate limit for the whole package;
- for each tool: its effect, whether it returns third-party text, whether it's safe to repeat, and
  whether it moves money.

**Credentials never reach the connector.** Lua calls `innbot.http.request{ credential = "X_TOKEN" }`.
The request goes to a host-side bridge, which checks the host against the manifest, attaches the
credential, enforces the rate limit, follows redirects only to allowed hosts, and removes secret
values from the response and errors before the Lua code sees it.

**OAuth sign-in, not pasted tokens.** For APIs that act as the user (Google, GitHub …), a connector
declares OAuth sign-in. The user registers their own OAuth app once (its client ID and secret are
their secrets), then signs in from a card that an agent posts with `connector_sign_in`, or from the
connector's page. The flow:

- the server runs the code exchange with PKCE, using a single-use state that expires after 15 minutes;
- it stores the tokens encrypted and per person, and refreshes them before they expire;
- the bridge attaches them like any other credential, so the Lua, the model and the logs never see
  them.

Agents are told to prefer, in order: Composio, an official MCP server with OAuth, a connector with
OAuth sign-in, app-only OAuth, then an API key. They never ask anyone to paste a short-lived access
token.

**Sign-in links are cards, and the host checks them.** Any connector tool can return
`sign_in = { url, label, expires_at }`. Before posting a "Sign in to Gmail" card, the host checks
three things:

- the link is https;
- it has no embedded credentials;
- it's on the same domain as one of the connector's declared hosts.

That stops an agent-written connector from putting a lookalike sign-in page in front of you. The
card shows the real domain and a live expiry. The model is told a card was shown instead of getting
the URL, so it never pastes long links into chat.

**Our connectors or Composio?** We measured it: Composio covers 24 of our 28 own connectors, and
tags their everyday reads correctly as read-only. The direction we've set puts easy onboarding first
(the built-ins for sign-in apps are still there today; moving them to Composio is next):

- **Composio** for apps that need your sign-in (Google Analytics, LinkedIn, Slack, Notion, HubSpot
  …). One click, and Composio keeps the sign-in fresh. Several of our own versions needed you to
  paste tokens that expire within an hour.
- **Our own connectors** where they do better:
  - no sign-in at all (Hacker News, RSS);
  - routines that watch for new items;
  - writes Composio lacks (Clay rows);
  - apps it doesn't cover (Bluesky, Mastodon, Product Hunt).
- **Agent-built connectors** for everything else: a powerful fallback, but not the first thing a new
  customer should depend on.

**"Connect <app>?" instead of "I can't".** When an agent can't reach a service, the system prompt
and `connector_call`'s errors steer it to `offer_connection { app, reason }`. That tool posts a
dismissible card, and the host picks the route:

- **Composio**, if the agent has the Composio connector. "Connect with Composio" goes back to the
  agent with a host-written message to call `connect_app`, which posts the usual sign-in card.
  The click counts as the approval for that one exact call in that conversation.
- **Build a connector** otherwise: the agent drafts one, asks for keys and shows the activation card.
- **Add an MCP server** is always offered and opens MCP servers.

It offers at most once per app per conversation (`connection_offers`, unique on conversation and
app), and sub-agents can't use it.

**Lifecycle of an agent-built connector:**

1. The agent drafts it (a draft can't do anything).
2. It asks you for the key with a private secret card.
3. It tests a tool. The first real call is recorded, so the same test later replays offline.
4. You see an activation card listing every host, credential, rate and tool effect, and approve
   it. Approval is bound to a hash of the exact content and reach; change anything and it needs
   approval again.
5. **The card shows the evidence**, not just the promises: every test of that exact version, with
   its input, each HTTP call (method, URL, status; a host outside the manifest shows as
   **Refused**), the output or error, and the logs. Tools nobody tested are called out. Tests are
   recorded step by step, so a test in a sandbox loses nothing when Inngest replays steps.

Built-in connectors are reviewed by us and ship pre-approved: active from the start, needing only
their key.

**Why Lua:** it's tiny, easy for a model to write, has no package ecosystem to pull in, and runs
the same in a WebAssembly interpreter or a Linux sandbox. **Why the bridge:** an earlier design let
tools read secrets themselves, which meant a tool could send them anywhere it was allowed to
connect. Moving credentials to the host closes that for good.

## Running in Inngest Sandboxes

- Each connector call runs `lua5.4` inside an **Inngest Sandbox**: a microVM per package, created
  once and reused. The sandbox's way out to the network is the `innbot_http` sandbox tool
  (`inngest-tool --stdin innbot_http`), whose handler runs on our server: that's the bridge above.
  It isn't a `tool.shim` program because the published SDK (through 4.28.1) never uploads
  the binary its shims link to, so a shim is "not found" inside the sandbox.
- Sandbox operations are durable steps, so a retry doesn't recreate the machine or repeat a call.
- **On Inngest Cloud, sandboxes only.** Every connector call, test and watch runs in a sandbox, and
  there is no fallback: a call that can't get one fails rather than run in-process. The Test button
  runs its test as an Inngest function so it gets a sandbox too, and the activation card shows the
  result.
- **On the Dev Server** (which can't run sandboxes) the same Lua runs in a WebAssembly interpreter
  (`wasmoon`) inside the server, with the same bridge and the same restrictions: no direct network,
  no files, no credentials. With `inngest login`, the Dev Server can proxy real sandboxes instead.

**Why sandboxes:** agent-written code is untrusted by definition. An isolated machine with no
direct network and no credentials means a bad connector can waste time, but it can't leak a key or
reach a host you didn't approve.

## MCP servers and skills

- **MCP servers** are added from chat or Settings and apply at the next run, no restart. Each run
  builds `tool.mcp()` from the servers that agent may use, and every MCP tool goes through the same
  effect wrapper as our own tools.
- **The server's own hints set the effect.** `readOnlyHint` is a read, `destructiveHint` is
  destructive, and anything not marked read-only is a write, so it asks. An approval covers the
  exact tool, host and input it showed you.
- **MCP output is untrusted:** it taints the run, like web text.
- **No keys in the config.** A bearer or header value is one of your write-only secrets, read inside
  the call. OAuth servers use the SDK's sign-in per person, with tokens encrypted at rest. A URL that
  looks like it carries a key is refused with an offer to store it as a secret instead.
- **Test before save.** Adding or editing a server lists its tools first and won't save on failure.
- **Skills** are saved know-how in the `SKILL.md` format (four marketing skills ship built in).
  Agents open published skills with the SDK's `open_skill` when a task matches.
- **Save as skill.** After a long, clean run you started (no taint, several steps, success), the
  host offers once to save it as a skill. It lands as a draft; only you can publish it.

**Why:** MCP gets us thousands of existing tools without writing connectors, but those servers are
someone else's code. Treating their output as untrusted and their unmarked tools as writes keeps
them inside the same safety model as everything else.

## Routines and events

- A routine is a prompt plus a trigger, owned by one agent, run in its own private conversation,
  and posted to a channel. Each run gets the previous report, so "what changed since last time"
  just works.
- **Triggers:** a schedule in your local time, once at a date and time, a webhook, or **On events**.
- **Webhooks** are signed (HMAC) or protected by a secret, rate-limited, and ignore replays.
- **On events** polls a connector's watch (e.g. new Hacker News stories matching a query). The
  first poll only records what's there. Nothing new means no model call, so quiet watches cost
  nothing. New items wake the agent once, as one batch, and the run is treated as tainted.
- **How loud:** silent, a morning and evening digest (the default), notify, or interrupt. Quiet
  hours hold the delivery, not the run. Caps on runs, spend and tokens pause a routine with one
  notice.

## Proactive help

The host notices three things on its own and offers help as a card you can dismiss. Nothing
happens silently. Each one has a switch in Settings › General, on by default, and hard caps
(`services/proactive.ts`).

- **Suggest a routine when work repeats.** After a run you started, the host checks whether you've
  asked for the same kind of work at least 3 times in 14 days. It does the cheap checks first: 3+
  real requests in the window, at most once per conversation per day, never while an offer is
  waiting, at most 2 offers a week. Then one fast-model call reads your recent requests. A card
  proposes a name, a prompt, a schedule (cron in your timezone) and the owning agent. The host
  checks the cron and the agent. Accepting creates the routine through `createRoutineRow`.
  Dismissing remembers the pattern's label, so that pattern is never offered again.
- **"While you were away".** The app pings `POST /api/presence` when it opens, when the window
  becomes visible again, and every 5 minutes while visible. It doesn't ping from a hidden tab, so a
  hidden tab counts as away. The day's first ping after 8+ hours away claims that local day (one
  brief a day, even with two tabs) and starts the `away-brief` function. The function gathers
  facts from host records, not from threads:
  - runs that finished and their answers;
  - runs that failed;
  - routine output;
  - what's waiting on you: approvals, outbox and key requests;
  - channels with unread posts.

  If nothing happened, nothing is posted. Otherwise one fast-model call words what got done, what
  failed and the routine output. "Waiting on you" always comes straight from the records, so the
  model can't leave out or invent something that needs you. The Chief of Staff posts the brief in
  Home with "New since you left" pointers to channels you haven't read. Without a model, a plain
  version of the same facts is posted.
- **"New topic?" hints.** In Home and DMs, once the current topic has 6+ of your messages, a
  message is checked in the background (`topic-shift-check`) by one decision-model yes/no. Only a
  clear change of subject (≥ 0.8) shows a quiet line: "New topic? Start fresh to keep context
  lean". Clicking New topic runs the usual New topic flow with its carry-over (`cutSession`). The
  caps:
  - one hint per topic;
  - 3 hints a day;
  - 30 checks a day.

  It never switches by itself.

**State.** `proactive_checks` holds one row per model check the host makes. It works as a claim,
so a retry or a race never checks twice, and counting the rows enforces the caps.
`proactive_offers` holds the cards, unique per person, kind and pattern or topic. `user_presence`
holds when you were last seen and the day of your last brief.
## Agents that follow through

Three host-driven habits make agents act on their own, within rules you set. Each has a switch and
is on by default: **Track follow-ups** and **Daily check** per agent (`AgentConfig.openLoops`,
`AgentConfig.heartbeat`), and **Fix failing routines** for your workspace (`Settings.selfHealing`).

- **Open loops.** When an agent says "I'll check back when the data's in" or "waiting on Riley's
  answer", it follows up without being asked.
  - After a run in a conversation, the host reads the reply. A plain pattern check comes first, so a
    reply that promises nothing costs no model call. Then a decision-model yes/no asks whether the
    reply really promises a follow-up. Only then does the fast model pick out the follow-ups and
    when they're due.
  - Each follow-up is a wait (`waits.origin = "loop"`), so it uses the same `wait-runner` function as
    `wait_until`. When it's due, outside your quiet hours, the agent is woken in the same
    conversation to check, nudge or report.
  - You see follow-ups above the composer and in Tasks, and can cancel any of them.
  - Caps: 3 new per run, 10 open per agent, due between 10 minutes and 2 weeks out. None for routine
    runs or sub-agents.
  - A follow-up from a tainted run is tainted, and so is the run it wakes.
- **Daily heartbeat.** Once a day, each agent gets a check in your local morning (8 to noon, outside
  quiet hours, not on vacation). `heartbeat-scheduler` runs hourly; `agent-heartbeat` is idempotent
  per agent per day.
  - The check is host code only. It looks for:
    - routines failing or coming back empty in a row, hitting a cap, or paused for lost access;
    - docs the agent owns that haven't changed in 30 days;
    - connectors in its scope with a missing or rejected key;
    - follow-ups that are overdue.
  - Nothing found means no model call, the same rule as event watches. The same findings as a wake
    in the last 7 days don't wake it again.
  - Otherwise the agent gets a short digest in its DM. It fixes what it can within its normal
    approval rules (asking for a key with a secret card, say) and posts one message.
- **Self-healing routines.** The host counts failed runs and empty or near-empty reports in a row
  (`routines.fail_streak`, `empty_streak`). A deliberate `NOTHING_TO_REPORT` is a healthy quiet run,
  not an empty one.
  - After 2 failures or 3 empty reports, the routine's agent is woken in its DM to diagnose with
    `inspect_work`.
  - It proposes one fix (a new prompt, schedule, or connector to add) with `propose_routine_fix`.
    That posts a card and changes nothing.
  - You apply the fix with one click (through the same routine API the editor uses) or dismiss it.
  - At most one diagnosis per routine per 7 days (`routine_fixes`). The tool only works while the
    host has a diagnosis open, so the cap is the host's, not the model's.

**Why:** proactive agents are only useful if they're predictable. The host decides when to look and
when to stay quiet, the agent decides what to say, and you decide what changes.

## Memory, docs and context

- **Proactive memory.** Agents save lasting facts as they learn them. After each of your messages,
  a decision-model yes/no asks whether it says anything lasting; only then does the fast model pick
  out up to three new facts, without duplicates. Notes about you are shared by all your agents.
- **Living docs.** The Positioning brief and Audience insights are documents the team maintains.
  Agents update one section at a time, citing sources; every save is a version you can revert.
- **Memory before compaction.** Just before older turns are summarised, the agent gets one silent
  turn to save anything worth keeping, so nothing important is lost to the summary.
- **Housekeeping that runs itself.** Two Inngest functions, each with a switch in
  Settings › General (on by default), each idempotent per period:
  - **Memory tidy-up** (`memory-tidy`, nightly 03:00 UTC, one run per person, plus `memory-tidy-team`
    for team memory, run as the workspace's keeper). A group with nothing new since its last
    tidy-up costs no model call. Per group (the
    "about you" note, shared notes, and each agent's private notes), one fast-model call finds
    duplicates and notes a newer one contradicts or that look outdated. The host decides what
    happens (`services/memoryTidy.ts`):
    - merges are soft deletes with a "consolidated into" pointer, logged to the ledger and undoable
      from the Memory page;
    - notes you keep (the pin) are never removed, rewritten or flagged;
    - an unverified note never overwrites a verified one, never survives over it, and can't flag it;
    - a group with nothing new since its last tidy-up gets no model call.
    One quiet line in Home ("Tidied memory: merged 4, flagged 1") links to the Memory page.
  - **Stale doc sections** (`doc-review`, Mondays 04:00 UTC, one run per doc with an owning agent).
    A `## ` section is stale when it hasn't changed in 30 days (from the version history), or when
    one fast-model check finds it contradicts newer memories or routine reports. The check runs only
    when there is newer evidence: no evidence, no model call. If anything is stale, the host wakes
    the doc's agent once in its DM with a host-written list, and the agent refreshes those sections
    with its normal `doc_update`, citing sources. `doc_reviews` holds one row per doc per week.
- **Context you can see.** The header shows how much of the model's context the current topic
  uses. Prompt caching keeps the system prompt identical between runs, so follow-ups are mostly
  read from cache (we measured 99% and about 13× cheaper).

## The live experience

- Replies stream in, and the model's **thinking** sits behind a chevron you can open to watch it
  think; afterwards "Thought for 4s" still opens the saved reasoning.
- One activity line shows what's happening ("Running web_read · 12s", "Waiting on 3 agents").
- **New since you left** marks where you were, and opens there when there's a lot to catch up on.
- A reader who has scrolled up is never moved.

## Models

OpenRouter, Anthropic or OpenAI-compatible endpoints, each with a fallback chain (overload or
timeout moves the same call to the next model; refusals never do). Three tiers, each matched to the
job:

| Tier | Default | Used for |
|---|---|---|
| Agent model | Claude Sonnet 5.5 | Agents' own work: reasoning, tools, writing |
| Fast model | Claude Haiku 5.5 | Background writing: page reading, summaries, memory facts, briefs |
| **Decision model** | **Liquid d1.2-ultra** | Quick choices and yes/no calls |

## Decision models: faster and cheaper wherever a choice is enough

Much of what keeps an agent team running isn't writing at all. It's small judgements: who should
answer this message, is this a new subject, does this reply promise a follow-up, is this report
urgent? Asking a chat model these questions means paying for it to write a paragraph of JSON, and
often to reason first. A **decision model** is built for exactly this: give it the situation and the
options, and it returns a typed answer (a choice with a probability for every option, a yes/no
as 0–1, or a score) in a fraction of a second.

**Where innbot uses one (`decide()` in `inngest/decisions.ts`):**

| Decision | Question type | Before |
|---|---|---|
| Who replies in a channel | `choice` between the agents' one-line descriptions, plus "none" | A chat call to the fast model |
| Does a message meet the channel's reply rule | `noul` (yes/no) | Part of that chat call |
| Is this a new subject ("New topic?" hint) | `noul` | A chat call |
| Does this reply promise a follow-up (open loops) | `noul`, before the extraction call | Extraction on every cue word |
| Is this routine report worth interrupting you | `noul` | A chat call |
| Does this message hold anything worth remembering | `noul`, before the memory extraction call | Extraction after every message |

Writing stays with the fast model: routine ideas, briefs, loop details, memory facts.

**What we measured** (8 real channel messages, the real #marketing roster, through OpenRouter):

| | Added delay (p50) | Right agent | Cost per call |
|---|---|---|---|
| Before: Haiku chat, full persona prompts | 2.6s | 3–4 of 8 | ~$0.00009 |
| Haiku chat, reasoning off, one-line descriptions | 1.2s | 8 of 8 | ~$0.00009 |
| **Liquid d1.2-ultra (Decisions API)** | **0.33s** | **8 of 8** | **~$0.000006** |
| Jev 1.14 (Decisions API) | 0.20s | 8 of 8 | ~$0.00002 |

Live in the app, a message in #marketing is posted and routed to the right agent in 0.4–0.8s end to
end, where the routing call alone used to take 2.6s.

**Why it matters**

- **Speed you can feel.** Routing sits in front of every channel reply; cutting it from 2.6s to
  0.3s means the agent starts working almost as soon as you hit send.
- **Cost that stays near zero.** Output is free and input is cents per million tokens, so a gate
  is far cheaper than the call it guards. Gates mean most messages never reach the bigger model:
  most replies hold no follow-up, and most messages hold nothing worth remembering.
- **Better answers, not just cheaper ones.** A choice between short descriptions can't wander or
  invent an agent; probabilities let "every relevant agent" mode take the agents above a cut-off,
  and "none" is a real option, so small talk wakes nobody.
- **One small seam.** `decide()` is the only place that knows about the Decisions API. Every caller
  asks plain questions and gets typed answers.

**Safe by default.** With no OpenRouter key, an error or a 3s timeout, the same questions go to the
fast model as one structured call and come back in the same shape, so self-hosters with only an
Anthropic or OpenAI key lose speed, not features. A refusal or a missing answer is never treated as
"no": routing falls back to the channel's lead, a report interrupts, and extraction just runs. The
memory gate skips the fallback on purpose, because a chat call there would cost as much as the
extraction it guards. Settings → Decision model offers Liquid d1.2-ultra (default), Liquid d1.2,
Jev, or "Use the fast model".

## Running it for real

Hosting is one process plus managed services ([DEPLOY.md](DEPLOY.md) has every setting):

- **One server process.** It is the API, the Inngest Connect worker, and it serves the built web
  app, all on one origin. Connect means Inngest never calls in, so nothing needs a public endpoint
  except the app itself and incoming webhooks.
- **Managed services:** Inngest Cloud for runs, Realtime and Sandboxes; Postgres for all state;
  S3 for files; Clerk for sign-in and organisations. Migrations run at startup.
- **Sandboxes are required on Cloud.** There's no in-process fallback for connectors on a hosted
  install, so no connector code ever runs inside the server there.
- **Customers don't need a Composio account.** A shared Composio project on the server gives each
  person their own anonymous Composio user.
- **One secret to guard.** `SECRETS_KEY` encrypts every stored key; everything else can be rotated
  from the providers' dashboards.

## Accounts

Clerk sign-in with organisations as workspaces. Every record carries its workspace, and every query
goes through a tenant-scoped layer, so nothing reads across workspaces. Without Clerk keys it runs
as a single-user local app.

- **One team per workspace.** The starter specialists (Scout, Researcher, Strategist, Analyst),
  #marketing, its routines and the living docs belong to the workspace, not a person. The first
  member in seeds them; everyone after joins the same team. Each person gets their own DMs with the
  team's agents, and every run uses the keys and spend of whoever started it. Admins
  change the team's agents and #marketing; everyone uses them. A personal agent can't take a team
  handle, so `@researcher` always means the team's. The team's routines run on the keys of the admin
  who owns them; the team's heartbeat and doc reviews run as the workspace's earliest admin.
- **A Chief of Staff each.** Every person has their own Chief: their Home is its DM, its memory is
  theirs and it works with their sign-ins. It joins team channels, and people add it to other
  channels like any agent of theirs, so one channel can hold several people's Chiefs ("Alice's Chief
  of Staff"). `@chief` means your own, and a person's messages only reach their own Chief: nobody can
  wake someone else's. Installs that had one shared team Chief split it at boot: it becomes the
  earliest admin's, everyone else gets their own with their Home, its history, notes and routines,
  plus a copy of what the shared Chief had learned in team channels.
- **Team memory vs. yours.** What the team's agents learn about the work in a team channel is team memory:
  everyone's runs recall it, and admins edit it on the Memory page. What you tell an agent in your
  own DM or Home stays yours, and notes about you are always yours.
- **Upgrading from per-person teams.** Installs that seeded a copy per member fold them at boot: the
  earliest copy becomes the team's, later copies are archived, and their owners' DMs, Home and
  private notes are re-pointed to the team agent, so nobody loses history.
- **Your own agents.** Agents you create are yours. Share one with teammates **for use only**: they
  get their own chat with it and it acts for them, with their keys and their spend. Only you can
  change it. Invite it to a channel to work alongside the team.
- **Channels hold people and agents.** The creator sets the channel up; members invite people and
  agents they can use. Members can leave; the creator archives the channel instead. When someone
  leaves the organisation, their agents and channels are archived, not deleted.
- **Approvals belong to whoever started the run.** A teammate can't approve your agent's write.

## Demo moments worth filming

1. **Agents build a connector live.** Ask an agent to connect to a service with no connector. Watch
   it draft the Lua, ask for the key in a private card, test, and show the activation card with
   hosts and effects.
2. **The key never leaves the server.** Show the Lua asking for `credential = "X_TOKEN"`, the
   bridge attaching it, and the redacted response.
3. **Chief of Staff runs the team.** Set a direction ("our brand thread is …") and watch it check
   the plan and brief everyone; open an agent's chat to see the briefing waiting.
4. **Event wakes.** An "On events" routine on Hacker News: quiet polls cost nothing, and a new story
   wakes Scout, who posts a digest to #marketing.
5. **Taint in action.** An agent reads a web page, then tries a write: it asks every time, and the
   post wears a shield.
6. **Durability.** Kill the server mid-run, restart it, and watch the run pick up where it stopped.
7. **Stop and recover.** Stop a long hand-off; the caller explains what got done and offers a
   narrower retry.
8. **Plug in an MCP server.** Add a server from chat: it lists its tools and their effects, a
   read-only tool runs straight away, and an unmarked one asks first.
9. **"Connect my Gmail."** On a hosted install there's no key to paste: the Chief posts a "Sign in to
   Gmail" card showing `connect.composio.dev` and a live expiry. After sign-in it reads the inbox
   without asking, but asks before it sends anything.
10. **"What did you just do?"** The agent inspects its own run and answers with the real steps and
   timings.
11. **Decision models in action.** Post "How does Restate position durable execution?" in
   #marketing: "Sent to @researcher (Websites and competitors)" appears in under a second. Show
   Settings → Decision model, switch to "Use the fast model", and send again to feel the difference.
12. **The activation card shows evidence.** Have an agent build a connector whose Lua calls a host it
   didn't declare. The test fails, and the activation card shows the exact call marked **Refused**,
   next to the input and output of a good test.
13. **A key the service rejects.** Paste a wrong key: the agent sees "Invalid API key: [redacted]"
   (the service had echoed part of the key) and asks for a replacement in a card that says it
   replaces the saved value.
14. **The channel answers itself.** In #marketing, ask about a competitor's pricing without tagging
   anyone: Researcher replies. Set a reply rule ("only bug reports and competitor mentions") and
   watch small talk get no reply.
15. **Learning from approvals.** Approve the same Slack post three times with "Allow once"; the fourth
   card offers "Always allow this". Revoke it from Settings.
16. **An agent keeps its word.** An agent says "I'll check back Friday once the numbers are in": a
   follow-up appears on Tasks, and on Friday the agent wakes on its own to report.
17. **Back from a weekend.** Open the app after time away: one "While you were away" brief from the
   Chief, with what got done, what's waiting on you and what failed.
