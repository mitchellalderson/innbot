# tern on Inngest: feature spec

What the product does and how its features work together, written for a rebuild on Inngest.
This document describes behaviour only. It makes no implementation choices; those belong to the
technical design.

- **Source:** tern as shipped at v0.1.0-alpha.6. Numbers are today's defaults, given as a starting point.
- **Sections:** [Backend](#part-1-backend) and [Mac desktop app](#part-2-mac-desktop-app).
- **Three features to get right:** [agents working together](#2-agents-working-together),
  [agent-built tools in Inngest sandboxes](#3-agent-built-tools), and
  [routines that bring in other agents](#4-routines).
- **Marked "Lesson":** something we built one way, found wrong, and changed. Keep the second version.

---

# Part 1: Backend

## 1. Core concepts

| Term | Meaning |
|---|---|
| **Agent** | A named worker (`@slug`) with its own persona, models, tools, memory, routines and direct chat (DM). |
| **Run** | One prompt driven to a final answer. |
| **Conversation** | A sequence of runs. One run at a time per conversation. |
| **Channel** | A shared stream that the user and agents post to. Three kinds: Home, agent DMs, topic channels. |
| **Sub-agent** | A child run started by a run, with a fresh context, that reports back. |
| **Routine** | A prompt plus a trigger, owned by one agent, that runs unattended. |
| **Tool** | Anything an agent can call. Every tool has an *effect*: read, write or destructive. |
| **Taint** | A mark on a run that has read untrusted content. It tightens what the run may do. |

### Rules that hold everywhere

1. **The backend owns all state.** Clients hold none. Closing the app loses nothing, and work continues.
2. **Runs are durable.** Every model call, tool result, approval and delivered message is recorded before the run
   moves on. An interrupted run resumes where it stopped and never repeats a completed tool call. A call that was cut
   off mid-flight and is not safe to repeat is recorded as interrupted, not retried.
3. **A run's settings are frozen at start:** persona, model, tools, memory scope, autonomy, working folder. Edits
   apply from the next run.
4. **The host decides, not the model.** Who may call what, who may wake whom, what needs approval and what a tool may
   reach are enforced outside the model.
5. **Power only narrows as it is handed on.** A sub-agent, delegate or routine never gets more reach than what
   started it.
6. **Approvals go to the user, in the place the work is happening.**
7. **Everything risky is recorded** in a tamper-evident activity ledger.

---

## 2. Agents working together

### 2.1 Agents

- Each agent has: name, `@slug`, avatar, persona, model with fallbacks, optional sub-agent model, tool scope, memory
  mode (private or shared), autonomy ceiling, a "can hand work to" list, routines, and a DM.
- A **default agent** always exists. Its DM is Home. It can be renamed but not archived or deleted.
- New agents start from a **starter** (about 23, grouped by category) or from Blank. Each starter carries a
  conservative autonomy ceiling.
- **A new agent's default tools:** every built-in except shell, no agent-built tools, no MCP servers, all skills.
  Every agent always keeps channel read/post, history search, memory, and the ability to request a secret.
- **System rules are always added under the persona** (memory, time, secrets, untrusted content, sub-agents, the
  other agents). A persona changes who the agent is, not the rules.
- **Isolation:** agents do not see each other's conversations or private memory. Notes about the user are shared by
  all agents.
- **Self-written role:** an agent created with only a name writes its own role from what the user says (never from
  tool output), may refine it over its first 3 messages, then it is fixed. The user can edit it or ask for it to be
  re-inferred. Re-infer always gives an answer.
- **Archive** hides the agent and pauses its routines. **Delete** shows the impact first, requires each routine to be
  reassigned or deleted, and is refused while the agent has work running or writes waiting. History keeps showing a
  deleted agent's name.

### 2.2 Channels

- **Home** (default agent), **agent DMs**, and **topic channels** (`#slug`, title, optional instructions added to
  every run there).
- A topic channel's timeline is made of **posts**: the user's messages, agent answers, routine results, sub-agent
  posts, system notes and needs-you items. Tool calls are not posts; the work behind a post can be opened read-only.
- **Members:** a **lead** (answers posts that mention nobody), the default agent (always present), and joined agents.
  An agent joins when the user adds it, mentions it, makes it lead, points a routine at the channel, or moves one of
  its conversations in. A "Name joined" note is posted.
- **One private conversation per agent per channel.** An agent's own turns are its history. Everyone else's posts
  arrive as a **catch-up digest** before each model call: the newest 20 posts since it last looked, trimmed, framed
  as information and not instructions. Older posts can be read or searched on request.
- **Access:** an agent reads and posts only in channels it belongs to, its own DM, and the conversation it is in.
- **Posting limit:** 10 posts per run. A post may be marked "needs you".
- **Channel suggestions:** an agent can propose a new channel but never creates one. The user accepts or declines,
  and can move the conversation and named routines there on accept.
- **Moving conversations** into a topic channel leaves a marker behind and an arrival post. Refused while work is
  running there.
- **Conversations are flat.** No reply threads, no side chats. A reply can quote a post, which only chooses who
  answers.

> **Lesson:** threads and side chats shipped and were removed. Nesting split context and hid answers. Flat streams
> plus "move to a channel" cover the need.

### 2.3 Who answers, and who can wake whom

| Situation | Result |
|---|---|
| User posts, mentions nobody | The lead answers. |
| User posts with **Let agents decide** on | One cheap routing step picks up to 3 members whose jobs fit and posts "Sent to @x". Any failure falls back to the lead. |
| User `@mentions` agents | Each one answers in parallel, in its own conversation. A non-member is added. |
| Agent `@mentions` an agent, wakes **off** (default) | The mention is visible and appears in digests. Nothing starts. |
| Agent `@mentions` an agent, wakes **on** | The mentioned agent runs, within the limits below. |

- **The user's mentions always wake.**
- **Agent-to-agent wakes are a per-channel switch, off by default.** When on: at most 2 hops in a row from the
  user's message, and 6 agent-started runs per hour. An agent never wakes itself, or the same agent twice from one
  post.
- When a limit blocks a wake, a system note says so. Agents see that note too.
- **A busy agent is not interrupted.** The message is queued and read at its next step.
- Routine posts and sub-agent posts follow the same wake rules.

### 2.4 Handing work to another agent

- An agent can start a sub-agent **as another agent**. The delegate works with its own persona, model, tools and
  memory, and reports back to the caller.
- **Who may hand to whom** is a per-agent list. The default agent reaches everyone, a user-made agent reaches nobody
  until chosen, and starters reach each other. Never itself.
- **Reach never widens.** The delegate runs under the lower of its own ceiling and the caller's. It cannot hand the
  work on again.
- **Agents are proactive about it.** Each run sees a short roster of the agents it may use (what each is for, its
  ceiling; capped at 12, ranked by fit to the request). The policy: hand over what is clearly in a specialist's lane,
  say so in one line first, brief fully, credit the result, one hand-off per task, never to get round a limit.
- **Cost follows the caller.** A delegate's usage counts against whatever started it, including a routine's caps.
- **Visibility:** the caller's conversation shows the delegate by name. The delegate's DM gets one pointer per batch
  that updates in place ("Working for Home · 4 tasks · 2 running", then "Worked for…"). Replying under it continues
  the work as that agent, with the brief and reports carried over.

> **Lesson:** agents spawned generic sub-agents instead of using the user's specialist agents. Delegation had to be
> made the default instinct, with the roster in every run.
>
> **Lesson:** delegated work was invisible in the delegate's own DM. The fix was a pointer, not a copied transcript.

### 2.5 Sub-agents

- A run can start children, wait for them, message them, cancel them, and read their reports. A child can ask its
  parent a question and waits for the answer.
- **Fresh context.** The brief is the child's first message. The parent receives only the final report, status
  lines and questions. A child's tool output never enters the parent's context.
- **Reports are capped** (8,000 characters) with the rest available on request.
- **Limits:** 4 concurrent per parent, 12 per run, 8 across the system, one level deep. Extra children queue. Each
  child has a step limit and a token budget, which the parent may raise up to a ceiling.
- **Hitting a limit ends with a closing turn:** the child gets one final turn without tools to write up what it has,
  marked as stopped.
- **Scope:** never more than the parent. Can be narrowed to read-only or a named list of tools. Children can never
  manage routines, set waits, activate tools, or change an agent's role.
- **A parent cannot finish while children are running.** Cancelling a run cancels everything under it.
- **The user can message a running sub-agent.**
- **Posting:** a child posts to a channel only if started with that permission, and then under `agent/label`.

> **Lesson:** children hit their budget mid-task and returned a half-sentence. The closing turn and raisable limits
> fixed it.

### 2.6 Approvals across agents

- **An approval or secret request waits in the conversation where the top-level work is.** A sub-agent's or
  delegate's request appears in the conversation that started it, labelled with who is asking. A routine's appears in
  the channel it posts to.
- Outside Home, it is a needs-you post in that channel **plus a pointer in Home**. Answering either closes both.
- Chat gateways (Telegram and similar) deliver the request to the chat that started the run.
- **Outbox:** a write nobody answers within 2 minutes, or with nobody connected, is queued, not denied. The run is
  told and carries on. Approving later runs it exactly once, optionally with edited inputs. Rejecting can carry a
  note. Items expire after 72 hours. A queued file edit whose file has since changed is marked stale and skipped.

> **Lesson:** approvals first all went to Home. Users lost track of which work they belonged to. They now sit with the
> work, and Home points to them.

### 2.7 Untrusted content across agents

- A run that reads untrusted content (free web text, third-party tool output, webhook or watch events) is **tainted
  for the rest of that run**. Its writes ask regardless of standing permissions, and "always allow" is not offered.
- **Taint travels with content:** a tainted run's posts are marked; reading one taints the reader; a run woken by one
  starts tainted; sub-agent reports, moved conversations, a routine's previous report and unverified memories all
  carry it.
- **Deliberate exceptions**, each added to stop approval fatigue: writes inside the run's own working folder, memory
  saves (stored as "unverified"), sub-agent coordination and channel posts.

---

## 3. Agent-built tools

An agent can build a tool for a service nobody has built one for, test it, and put it to use in the same
conversation. **In the rebuild these tools run in Inngest sandboxes.** The behaviour below is what must carry over.

### 3.1 What a tool package declares

A package is one unit with a name, description and one or more tools. It can also define **watches** (event polls
that trigger routines). It declares up front:

- **Where it may connect:** exact hosts, optionally with paths. No wildcard-everything. Every request and every
  redirect is checked.
- **Which credentials it uses**, by name, and how each is attached (header, bearer, query, basic, or an OAuth
  sign-in with scopes). **The tool never sees the value.** The host attaches it and removes it from responses and
  errors.
- **A rate limit** for the whole package, shared by every caller. Declaring more hosts does not raise it. A
  service's "slow down" response pauses the package.
- **For each tool:** its effect (read, write, destructive), whether it returns third-party text, whether it is safe
  to repeat after an interruption, its inputs, and whether it moves money or places trades.
- **Resource limits** on time, memory and response size. No access to files, other processes or other tools'
  storage. It gets its own small per-account storage.

### 3.2 Lifecycle

| Step | What happens | Who decides |
|---|---|---|
| 1. Sign-in method | The agent looks up how the service authenticates and shows the options. | **User** picks. The agent never chooses. |
| 2. Draft | The agent writes a draft, or generates one from an API description. A draft does nothing until activated. | Agent, no prompt |
| 3. Credential | The agent asks for a secret by name with a reason. The user types it privately. The agent learns only "set", "skipped" or "timed out". | User |
| 4. Test | The agent runs one draft tool. The first real call is saved as a recording; the same call later replays with no network and no prompt. | Asks if the draft can reach the network or use a secret |
| 5. Activate | A card shows everything the package can do: hosts, credentials, rate, each tool and its effect. | **User, every time.** No "always". |
| 6. In use | Tools are available from the next message. No restart. | — |
| 7. Change | A new draft, the earlier tests re-run, activate again. The card shows what changed in reach. | User |
| 8. Remove | The user removes it. | User |

- **Approval binds to exactly what was shown.** If the package's content or reach differs from what was approved, it
  does not load until approved again.
- **Tests carry the tested tool's effect:** a destructive tool asks every time; a money-moving tool cannot be tested.
- **Recorded tests replay offline,** so a package can be checked without credentials.
- **From an API description:** read operations become read tools returning untrusted text, deletes become
  destructive, everything else write. Large APIs are listed for the user to choose from, not generated whole.
- **Multiple accounts:** one package can hold several connections (work, personal). Reads use the default; writes
  must name the account, and the approval card names it too.

### 3.3 Sharing tools between agents

- **Each agent's tool scope lists which packages it may use.** A new agent gets none. The user grants them.
- A sub-agent or delegate never gets a tool its caller does not have.
- **Bundles** package tools, skills, routine templates and agent profiles for another install. Secrets never travel.
  Installing shows the full plan first; tools arrive inactive and each needs its own activation; routines arrive
  paused; a bundle never replaces something of the user's. Bundles can be signed. There is no store.
- Tools can be offered to other AI clients over MCP. Calls arriving that way start tainted.

### 3.4 How tool effects drive approvals

| Effect | Behaviour |
|---|---|
| Read | Never asks. |
| Write | Asks unless the user has granted it. |
| Destructive | Asks every time. "Always" is never offered. |
| Moves money / trades | Refused outright, at every autonomy level. |

- **Approval answers:** once, for this run, for this conversation, or always. Each covers exactly what was shown; a
  different tool, host, account or input asks again.
- **Autonomy levels**, lowest to highest: read only · ask first · code (per agent, opt-in) · mostly on its own
  (default) · full. The level in force is the lowest of the global setting, the agent's ceiling and the routine's
  level. A ceiling is a cap, never a grant.

### 3.5 Other ways agents gain abilities

- **Compute tool:** runs short scripts that call the run's tools as functions, with parallel calls. Every call goes
  through the normal checks. Writes from scripts are off unless enabled. A call needing approval pauses the script.
- **Skills:** saved instructions an agent loads when relevant. After a long, clean run of the user's own, the host
  offers once to save it as a skill. It writes a draft; only the user can publish it. Never offered for routines,
  sub-agents or tainted runs.
- **MCP servers:** added, tested, switched on and off and removed without a restart, from chat or the app. A server
  is tested before it is saved. An agent-initiated add always asks.
- **Sign-in connections:** OAuth where a service offers it, several accounts per service, tokens refreshed by the
  host and sent only to declared hosts.
- **Web reading:** the calling agent never reads a raw page. A separate, powerless reader fetches it and returns
  structured data (title, headings, tables, links) that does **not** taint. Free text or an answer must be asked for
  by name and does taint.

> **Lesson:** approval was first tied to a package's name, so it could change after approval. It is now tied to the
> exact content and reach shown.
>
> **Lesson:** tools once read secret values themselves and could send them anywhere they were allowed to connect.
> Credentials moved to the host.
>
> **Lesson:** web fetches first returned prose, so every fetch tainted the run and every later write asked.
> Data-only became the default.
>
> **Lesson:** a model told a user to put a key in a file, and another declared "any host". Both are now blocked by
> validation, not left to guidance.

---

## 4. Routines

### 4.1 What a routine is

- A prompt plus a trigger, **owned by one agent**, run in **its own private conversation** (not the chat that made
  it). Its final answer is **posted to a channel**: the owner's DM by default, or the topic channel it was made in or
  assigned to.
- It can also be sent to a chat target outside the app (Telegram and similar), or nowhere.
- It runs knowing nobody is watching: it does not ask questions, and says nothing if there is nothing to report.
- **Each run is given the previous run's report** as data, so "what changed since last time" works.

### 4.2 Triggers

| Trigger | Behaviour |
|---|---|
| **Repeating** | A schedule in the user's local time. |
| **Once** | A local date and time. Turns itself off after running. |
| **On events** | Polls a tool package's watch. Nothing new means no model call. The first poll only sets a baseline. Many new events share one run. |
| **Webhook** | User-created only; agents cannot create them. Signed or secret-protected, rate-limited, replays ignored. |

- **Gate:** an optional no-cost check before each run. False skips the run. A broken gate lets the run go ahead.
- Event and webhook runs start tainted, so their writes ask or queue.

### 4.3 Bringing in other agents

A routine can:

- **Belong to another agent.** An agent can create a routine *for* a colleague it may hand work to. The routine is
  then that agent's; the creator cannot change it later, and the user manages it.
- **Post into a topic channel.** Its agent joins the channel.
- **`@mention` other agents** in its post, which wakes them under the channel's wake rules.
- **Delegate or fan out to sub-agents** during its run. Their usage counts against the routine's caps.
- **Be answered.** A user's reply in the channel reaches the routine's agent in its channel conversation, not the
  routine's private one.

### 4.4 How loud a result is

Every result that has something to say is posted to its channel. **Initiative** only decides the push:

| Level | Behaviour |
|---|---|
| Silent | Posted, no push. |
| Digest (default) | Batched into a morning and an evening message. |
| Notify | A cheap check decides whether to interrupt now or wait for the digest. Failures always push. |
| Interrupt | Pushed at once. Right for reminders. |

- A **global dial** shifts every routine quieter or louder, with a vacation setting that silences all.
- **Quiet hours** (22:00–07:30 by default, overridable per routine): the run happens on time; the **delivery** is
  held and sent combined when the window ends. "Urgent" bypasses.
- During quiet hours a routine does not ping for approvals. Its writes go straight to the outbox, and the eventual
  delivery says what is waiting.

### 4.5 Missed runs, failures, caps

- **Missed runs collapse into one.** A machine that was asleep runs each routine once on wake, then carries on.
- **A run cannot start twice** for the same slot.
- **Failure** is posted ("Failed: …") and delivered like any result.
- **Caps** per routine or as a global default: runs per day, spend per day, tokens per run. Reaching a daily cap
  pauses the routine until the next day with exactly one notice. "Run now" is not blocked but counts.
- A routine's autonomy level can be set only by the user.

### 4.6 Waits

- A one-off "tell me when": check a read tool, a public address or a plain delay until a condition is met or time
  runs out (24 hours at most). No model call while waiting.
- When it fires, it starts one run in the **same conversation** with the result. It never interrupts a running
  conversation.
- Up to 5 per agent. Shown as "Waiting: …" with Cancel. Not available to sub-agents.

> **Lesson:** routines first ran in the chat that created them and filled it up. Each now has its own conversation.
>
> **Lesson:** a routine made in a channel "for Research" was filed under the default agent and could not be found. A
> routine now belongs to the agent that runs it, posts where it was made, and is listed in three places.
>
> **Lesson:** quiet hours hold the delivery, not the run.
>
> **Lesson:** new routines default to digest. Interrupt-by-default trained users to ignore them.

---

## 5. Supporting features

### 5.1 Conversations and context

- **Sending while a run works does not stop it.** The message is queued and read at the run's next step. Stop still
  stops.
- **Continuous streams** (Home, each DM, each gateway chat) are cut into sessions after a long idle spell, at a new
  day, or on **New topic**. Never mid-run. The new session starts with a summary of the last, what is still open, and
  the last two exchanges.
- **Compaction:** near the model's limit, older turns are replaced by a summary. Full history stays searchable.
  Before compacting, the agent gets one silent turn to save lasting facts to memory.

### 5.2 Memory

- **Profile notes:** one about the user (shared by all agents), one per agent. Always in context, size-capped. A
  write over the cap is refused with a request to tidy up.
- **Long-term memories:** private per agent, or a shared pool. Saving never asks. Limits per entry, per run and per
  pool.
- A memory saved in a tainted run is **unverified**; recalling it taints the reader.
- Read-only agents can still keep notes. The user can view, edit, delete and clear everything.

### 5.3 Models

- Any major provider, including local ones. Keys are checked before saving.
- **Fallback chain:** an ordered list. After repeated overload, timeout or auth failures, the same call moves to the
  next model. Refusals never fall back. The model that answered is recorded.
- **Prompt caching** is used where the provider supports it, and the hit rate is shown in usage.

### 5.4 Secrets

- Named values. **Write-only** in every surface, removed from logs, tool results and reports.
- An agent can request one by name; it never sees the value.

### 5.5 Oversight

- **Activity ledger:** an append-only, tamper-evident record of approvals, effects, grants, activations,
  connections and memory writes.
- **Tasks:** one list of everything that needs the user, is running, queued, held, scheduled, waiting, or failed in
  the last day.
- **Security audit:** a report of what is exposed and what to review.
- **Spend:** per-routine and daily totals against caps.

### 5.6 Reach beyond the app

- **Chat gateways** (Telegram today): pair a chat, talk to any agent, receive routine results, answer approvals with
  buttons. An agent can have its own bot.
- **Paired devices** with scoped access: read, chat, or owner.

### 5.7 Files and commands

- Each run works in **one folder**, chosen per conversation, channel or agent. File tools cannot reach outside it;
  attempts are refused, not asked.
- Commands run isolated, with no network unless asked for each time, and no access to secrets.
- **Code mode** (per agent, opt-in): edits and build/test commands in the folder do not ask. A snapshot is taken
  first, with undo.

### 5.8 Designed, not built

Carry these as ideas, not as existing behaviour: multi-user teams, fully quarantined sub-agents, routines triggered
by a message or an internal event, per-channel spend budgets, editing a post, a quick switcher.

---

# Part 2: Mac desktop app

## 6. Principles

1. **Clean and simple, with plenty of white space.**
2. **Shorter, clearer, fewer words.** One short line per option. Detail goes in a tooltip or the docs.
3. **Plain, calm voice.** Sentence case. Say what happened and what is needed next. No hype.
4. **The app holds no state.** It can be closed mid-run. On reopening, everything is as it was.
5. **Show the work where it happens.** Approvals, results and status sit in the conversation they belong to.
6. **Never move the reader.** The view does not jump under someone who is reading.
7. **Nothing is saved or installed before the user has seen what it can do.**
8. **Every destructive action states its impact first.**
9. **Secrets are never shown again** once saved. The clipboard is read only on a click.
10. **A feature the backend does not offer is hidden,** not shown broken.
11. **Colour is never the only signal.** Status has a shape and a word.

## 7. Layout

- **Three columns:** sidebar, centre (a conversation or a library page), and a right column (side panel or a
  read-only view of past work). Narrow windows drop the right column first.
- **Sidebar, top to bottom:**
  - New topic.
  - **Home**, with a count of everything waiting for the user, anywhere.
  - **Fleet line:** "1 needs you, 2 working". Clicking opens the first agent that needs the user.
  - **Agents:** each with a status mark, a waiting badge and an unread dot.
  - **Channels:** `#slug` with unread and working marks. Archived channels in a list with Restore.
  - **Library:** Tasks, Routines, MCP servers, Bundles, Connections, Activity ledger.
  - **Spend today** against the cap.
  - **Connection state**, which opens the server switcher.

## 8. Conversations

### 8.1 The stream

- User messages are a **flat, full-width soft tint**. Agent replies sit directly on the background at the same text
  edge. The same treatment is used in Home, DMs and channels.
- **In order of appearance:** messages, work cards, sub-agent cards, approval and secret cards, routine cards, quiet
  one-line notes (memory saved, summarised, retried), session dividers, posts from elsewhere, and a footer when a run
  stops or fails.
- **Session dividers** say why the session was cut. Clicking shows the summary that was carried over.
- **Empty state:** "What should NAME do?" and one line saying it has its own chat, tools and memory, and that work
  continues if the window closes.

> **Lesson:** right-aligned chat bubbles made long threads hard to scan. A flat tint with one shared text edge reads
> better.

### 8.2 Live activity

- **One activity line** under the newest item shows the phase and elapsed time: Thinking, Writing, Running a tool,
  or "Waiting on 3 agents · 1 done". Its job is to show that a quiet stretch is not a hang.
- Reply text streams in, then is replaced by the stored message.
- **Reasoning** is behind a chevron, only when there is some. Afterwards the message keeps a collapsed "Thought for
  12s". It can be turned off globally and is never sent to channels.

> **Lesson:** a live step list in the side panel duplicated the conversation. Activity lives in the conversation only.

### 8.3 Tool calls

- Calls between two messages form **one work card**: "Worked for 42s", one line per call. Clicking a line shows its
  output; a running tool shows its live output.
- A finished card with more than six calls **folds to a tally** ("list_dir ×40, read_file ×3").
- **Topic channels show posts, not tool calls.** The work is behind **See work**.
- The **run inspector** shows every step of a run, including which fallback model answered and why, with a "copy
  run details" action.

### 8.4 Scrolling

- New content is pinned to the bottom while the user is at the bottom.
- A growing reply is followed **until it would outgrow the view**, then its top is anchored and following stops.
- **A reader who has scrolled up is never moved.** New arrivals wait behind a "Jump to latest" pill.
- Long messages collapse with Show more; **the clicked text stays in place**.
- Previews are cut at a word and never show broken formatting.

> **Lesson:** the view used to jump to the end of a long reply, so users had to scroll back up to start reading.

### 8.5 Sending

- Enter sends; Shift+Enter is a new line.
- **Sending while the agent works queues the message.** The composer says "NAME will read this at its next step.
  Stop ends the run."
- A failed send shows "Not sent" with Retry, and returns the text to the composer if nothing was delivered.
- **New topic** starts a fresh session in the same stream.

## 9. Multi-agent experience

- **Every post has an avatar and a name.** Sub-agents show as `agent/label`. Each agent has a generated face and
  colour, editable. Views always use the agent's current name.
- **Channel header:** members with the lead first and starred, **+ Agent**, a count of routines posting here, the
  folder, and settings.
- **+ Agent** is a searchable checklist with Select all and bulk add.
- **`@` completion** lists members first, then other agents marked "will join".
- **Live lines** at the bottom of a channel, one per member at work: "Research · Running http_fetch".
- **Quiet centred notes** for joins, routing ("Sent to @x") and blocked wakes.
- **A shield** marks posts written after reading untrusted content.
- **A fan-out is one card:** a line per child with status, its question, "Waiting for your approval", or its
  result. A line opens the child's conversation, where the user can message it.
- **Delegated work** shows as one pointer in the delegate's DM, updated in place.
- **Recent work** in an agent's side panel lists batches delegated to it and its routine runs. Each opens where it
  ran.
- **Channel settings** state the wake limits in words, next to the switch.
- **Channel suggestions** arrive as a card: Create #slug or Not now, with checkboxes for what to move.

**Fleet status:** one state per agent, first match wins: offline, needs you, working, over budget, archived, done
recently, idle. Each has its own shape and a tooltip.

> **Lesson:** adding agents to a channel one at a time from a menu was tedious. A checklist with bulk add replaced it.
>
> **Lesson:** offline is checked first, because no other count can be trusted without a connection.
>
> **Lesson:** a lost "finished" signal left Home spinning forever. The app now re-checks every busy state after a
> reconnect, a Stop, or a gap in updates.

## 10. Approvals and requests

### 10.1 Approval cards

- **Placed where the work is**, with a pointer in Home (Go to, Approve once, Deny).
- The card names **who is asking** ("Research wants to run shell"), the effect, a summary, **why it is asking**, the
  input (collapsible), and what each choice covers.
- **Choices:** Allow once · for this run · for this conversation · Always allow this · Deny.
- **A plain Enter never approves.** Approving takes ⌘⏎; Esc denies.
- Tainted runs offer no standing choices and say why.
- **Answered cards collapse** to a one-line outcome.
- **Identical approvals in a row collapse** to "tool · summary ×8 approved".
- Several waiting read-only requests from one piece of work become **one card** with Allow all and Deny all.

### 10.2 Outbox

- A **strip above the composer** shows this conversation's queued writes. It is always visible, unlike a pointer
  that may be pages up.
- Each item: Approve, Edit then approve, or Reject with a note. Shows when it expires.
- Out-of-date items offer only Discard.

### 10.3 Secrets and sign-in

- **Secret request:** an inline card in the conversation. The agent's reason is labelled as the agent's words.
  Paste and Show buttons. After saving it collapses to "NAME saved".
- **Sign-in:** an app-wide card over any page, because it is about the browser, not the conversation. Shows "N more
  waiting".

### 10.4 Notifications and badges

- A system notification when the window is unfocused or another conversation is open: a finished run (with a
  preview), an approval (with Allow once and Deny buttons), a secret request, a sign-in.
- Quiet routine runs do not notify.
- **Waiting badges** count per conversation; Home's counts everything. The Dock badge counts pending requests.
- Unread state is per device.

> **Lesson:** approval fatigue was the biggest UX problem. What fixed it, together: scoped "allow" choices,
> collapsing repeats, bulk answers, fewer things that ask at all, and a more trusting default.

## 11. Routines in the app

- **One row design, three places:** the agent's side panel, the channel's side panel, and Library › Routines.
- A row shows the **schedule in words** ("Weekdays at 8:00 AM"), the next run ("Tomorrow 8:00 AM"), and its state:
  "Paused: budget · resumes …", "Last run failed", "Last run quiet".
- Row menu: Run now, Edit, Pause/Resume, Delete.
- **A routine made in chat appears as a card** in the conversation that opens the editor.
- **Editor, top to bottom:**
  1. What to do.
  2. Trigger: Repeating (presets, with a live "in words · Next: …" preview), Once, On events, Webhook.
  3. Done by (which agent) and Post to (Home, a DM or a channel).
  4. Also send to.
  5. Initiative.
  6. A collapsed group for quiet hours, urgency, caps and the gate.
- Webhook address and secret are shown once, with copy buttons.
- **Waits** show as a strip above the composer: "Waiting: …" with Cancel.
- **Tasks page:** Needs you · Running · Queued · Scheduled · Failed recently, across all agents and channels. Each
  row opens where the item lives.

## 12. Agents in the app

- **One sheet for create and edit.** Visible: starter, name, an optional description, model. Everything else is
  under one collapsed **Advanced** row whose subtitle summarises what is inside.
- **Starter chooser:** one field that opens a searchable, grouped list. Blank is always first.
- **Name only is enough.** The agent writes its own role, shown in the sheet with Edit and Re-infer.
- **Autonomy ceiling:** a low-to-high scale in plain words (Read only, Ask first, Code, Mostly on its own, Full).
  "Use my global setting" is set apart. The copy says it is a cap, never a grant.
- **Code mode** opens a confirmation that lists what it does not protect, with an "I understand" tick. The header
  shows when it is active.
- The sheet shows, read-only, the system rules added to every agent.
- Errors show above the buttons. "Changes apply from its next run."
- **Delete** loads the impact, asks what to do with each routine, and stays disabled while anything blocks it.

> **Lesson:** 25 starter chips did not scale. One searchable list did.
>
> **Lesson:** a sheet showing every option at once was daunting. Common path first, the rest folded away, nothing
> removed.
>
> **Lesson:** a required persona stopped people creating agents. Name-only creation removed the barrier.
>
> **Lesson:** raw level names in a radio list meant nothing to users. A worded scale did.

## 13. Tools, models and settings

- **Side panel**, in order: All runs, Recent work, Routines, Usage, Tools, Memory. Secondary sections are a single
  quiet row with a count ("Tools · 14", "Memory · 6") until opened.
- **Tool detail** states its effect in words: "Never asks." / "Asks unless you chose Always allow." / "Asks every
  time."
- **Memory:** tap to rewrite or delete. Unverified notes are marked. Clear confirms and says it is recorded.
- **Model picker:** searchable, never requires typing an id. **Fallback editor:** rows labelled Primary and Then
  try, reorderable.
- **Provider setup:** pick a preset, paste a key (checked at once: "Key works — 42 models"), pick a model.
- **Provider errors** are one plain sentence naming the provider, with **Fix in Models** and **Show details**.
- **Tool and server setup:** test before saving ("Connected — name, 12 tools"). Pasted configuration is reviewed
  before anything is saved. Key-like values are offered as secrets.
- **Bundles:** the full plan is shown before install, and what to do next after.
- **Settings is one window** with search across every section. A changed setting shows a mark with reset. Settings
  that need a restart say so. A setting that affects safety has a one-line note, highlighted when the current value
  is the less safe one. Agent settings stay in the agent sheet.
- **Activity ledger:** a verdict banner ("Intact · N entries"), filters, and rows that open what they refer to.

> **Lesson:** four separate dialogs for models, secrets, configuration and settings became one window with search.
>
> **Lesson:** a "28k / 128k" context meter was wrong for most models. Limits must be per model.

## 14. First launch, connection and quitting

- **Welcome:** a calm screen with "Start on this Mac" first and "Connect to a remote server" second. Technical
  detail is behind Details.
- **No model yet:** setup appears inline in the conversation.
- **Offline:** the footer says "Reconnecting…" and sending is disabled. After reconnecting the app refreshes
  conversations, running work and pending requests.
- **Version mismatch:** one strip across the top with Restart.
- **Closing the window keeps work running.** Quitting completely asks only if runs would be interrupted, names
  them, and says they will resume.
- **Shortcuts:** ⌘N new topic · ⌘, settings · ⌘⌥I side panel · ⌘⏎ approve · Esc deny · ⌥⌘Q quit completely.

> **Lesson:** the first-launch screen said "tern isn't running" with a socket path. A plain welcome with one obvious
> button replaced it.

## 15. Look and feel

- **Tone:** simple, warm, clean. Warm paper surfaces and sharp ink; no pure white or pure black.
- **One loud element:** a three-colour stripe, used at most once per view.
- **Depth from surface tone only.** No shadows, gradients or glass. Dark mode is its own palette.
- **One accent** for the primary action, selection and Send. A second for hover and focus. Red only for destructive
  actions. Amber outlines things waiting for the user.
- **A dark border means "you can click this".** Hairlines are for dividers.
- **Status is a dot and a word.** No pills, chips or uppercase labels.
- **Type:** a display face for the wordmark and titles only; a sans for everything else; mono for code and tool
  calls.
- **Motion is functional:** a streaming caret, a pulse on "working", short expands. Reduced motion is respected.
- **Density:** a centred, limited-width transcript and generous empty space.

**Still undefined in the current design system:** component rules for tool rows, approval cards, dialogs, menus and
toggles; an icon set; disabled states.
