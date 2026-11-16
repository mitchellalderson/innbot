# Quick start

> Five small files, then an agent that answers, remembers the customer and survives a restart.

## Install

You need Node.js 20+, an Anthropic API key, and Dev Server 1.52.0 or newer.

```bash
npm install inngest@agents zod @anthropic-ai/sdk
```

**`inngest@agents`, not plain `inngest`.** The agent primitives are experimental and ship on their own prerelease tag, so `inngest@latest` does not have `inngest/experimental/agents` in it at all and every import on this page would fail. Install the tag rather than the version it resolves to today: it moves as the work does, and a pinned version goes stale against these pages within days.

`1.52.0` is the first Dev Server with `step.subscribe`, which is how an agent reads its inbox. `inngest-cli@latest` is newer than that, so the command below is already right - the version matters only if you pin the CLI or have an older one installed, where the failure is confusing rather than clear.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

## Create the client

```typescript {{ title: "inngest/client.ts" }}
import { Inngest } from "inngest";
import { createAgents } from "inngest/experimental/agents";

export const inngest = new Inngest({ id: "support" });

export const agents = createAgents(inngest);
```

A thread is its own run, so it remembers because it's running, not because something is storing it for you - there's no database to set up. [Threads →](/docs-markdown/labs/agents/threads#what-a-conversation-keeps)

## Pick a model

```typescript {{ title: "inngest/models/claude.ts" }}
import { anthropic } from "inngest/experimental/agents";

export const claude = anthropic({ model: "claude-sonnet-5-5" });
```

## Add a tool

A tool is a function the model can call. It runs in your app, as a durable step.

```typescript {{ title: "inngest/tools/lookupOrder.ts" }}
import { tool } from "inngest/experimental";
import { z } from "zod";

export const lookupOrder = tool.step({
  description: "Find an order by ID",
  input: z.object({ id: z.string() }),
  run: async ({ id }) => {
    return { id, status: "shipped", eta: "Friday" };
  },
});
```

## Write the agent

```typescript {{ title: "inngest/agents/support.ts" }}
import { eventType } from "inngest";
import { z } from "zod";
import { agents } from "../client";
import { claude } from "../models/claude";
import { lookupOrder } from "../tools/lookupOrder";

export const question = eventType("support/question", {
  schema: z.object({ customer: z.string(), text: z.string() }),
});

export const support = agents.agent({
  id: "support",
  triggers: [question],
  thread: "event.data.customer",
  model: claude,
  system: "You answer questions about orders. Keep it short.",
  tools: { lookupOrder },
});
```

- **Triggers** (line 13): Anything a function can trigger on. Here, an event. [Agents](/docs-markdown/labs/agents/agents#other-ways-to-start)

- **Thread** (line 14): Questions with the same customer land on one thread, so the agent remembers what was said. [Threads](/docs-markdown/labs/agents/threads#which-conversation-is-this)

- **Model, prompt and tools** (lines 15-17): With no handler, the agent sends each message to the model and runs its tool calls until it answers. [Models](/docs-markdown/labs/agents/models#delete-the-handler)

## Serve it

```typescript {{ title: "inngest/serve.ts" }}
import { createServer } from "inngest/node";
import { agents, inngest } from "./client";
import "./agents/support";

createServer({
  client: inngest,
  functions: agents.functions(),
}).listen(3000);
```

`agents.functions()` returns the agents defined so far, plus the functions that hold their threads and their state, so import every agent file before you call it. One agent is more than one function, which is why the list is longer than you might expect. [Reference: the thread →](/docs-markdown/labs/agents/reference#the-thread) Start the app and the Dev Server:

```bash
npx tsx inngest/serve.ts
```

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

## Ask it something

Send the event from the Dev Server's **Send event** button, or from code:

```typescript {{ title: "ask.ts" }}
import { inngest } from "./inngest/client";

await inngest.send({
  name: "support/question",
  data: { customer: "42", text: "Where is order 7?" },
});
```

## See the run

Open the Dev Server at [localhost:8288](http://localhost:8288). The run shows each model call and the `lookupOrder` call as its own step, and the last model call holds the answer.

Ask again for customer `42` and the model sees the first question too.

Ask again right away and the question joins the run still answering the first; wait longer and a fresh, short-lived run picks the thread up where it stopped — either way the model sees the same history. Restart the app in between and nothing is lost.

The answer is the run's output, which [`result()`](/docs-markdown/labs/agents/agent-teams#call-it-from-code) returns when you start the agent from code. To send it somewhere, give the model a tool you write. [Tools →](/docs-markdown/labs/agents/tools)

## Next

- [Agents](/docs-markdown/labs/agents/agents) grows an agent from an id to a handler with triggers and steps.
- [Models](/docs-markdown/labs/agents/models) covers the loop an agent with no handler runs, and how to take it over.
- [Recipes](/docs-markdown/labs/agents/recipes) are complete examples to copy.