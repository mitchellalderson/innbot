# Inngest Agents

> Build agents that keep a thread going for days, take new messages mid-task, and never repeat finished work.

> **Info:** Inngest Agents is experimental and moves fast. Install it with npm install inngest\@agents - the primitives are not in inngest\@latest - and import it from inngest/experimental/agents. The API may change between releases. What's Labs?

An agent is an Inngest function that holds conversations. Every model call and tool call is a durable step, so a crash or a deploy never repeats one.

- **No loop to write.** A model, a prompt and tools make a whole agent. [Agents →](/docs-markdown/labs/agents/agents)
- **Threads that remember.** A pull request, a ticket or a customer is one thread, with its history and state. [Threads →](/docs-markdown/labs/agents/threads)
- **New messages reach the model mid-task.** Everything that arrives lands in the next model call. [Inboxes →](/docs-markdown/labs/agents/inboxes)
- **A machine per thread.** The model's shell pauses when the run ends and is back on its next use. [Sandboxes →](/docs-markdown/labs/agents/sandboxes)
- **Agents that find each other.** The model looks up other agents and hands them work. [Agent discovery →](/docs-markdown/labs/agents/agent-discovery)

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
  system: "You answer questions about orders.",
  tools: { lookupOrder },
});
```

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

Send a `support/question` event and the model looks up the order and answers, in the run's output. A question from the same customer days later picks up the same thread.

## Concepts

Read them in order, or jump to the one you need.

1. [Agents](/docs-markdown/labs/agents/agents): run as functions Inngest starts, retries and records.
2. [Threads](/docs-markdown/labs/agents/threads): group events into one thread.
3. [Inboxes](/docs-markdown/labs/agents/inboxes): let an agent keep listening while it works.
4. [Models](/docs-markdown/labs/agents/models): call a model in a loop of turns you rarely write.
5. [Tools](/docs-markdown/labs/agents/tools): give a model its only way to act on the world.
6. [Skills](/docs-markdown/labs/agents/skills): give the model know-how it reads when it needs it.
7. [Sandboxes](/docs-markdown/labs/agents/sandboxes): run code on the thread's own machine.
8. [Calling home](/docs-markdown/labs/agents/calling-home): lets sandbox code call your tools, inside your run.
9. [Agent Teams](/docs-markdown/labs/agents/agent-teams): start an agent, talk to it, wait for its result.
10. [Agent discovery](/docs-markdown/labs/agents/agent-discovery): publishes a card for every agent, so models find them.
11. [Reliability](/docs-markdown/labs/agents/reliability): retries, depth limits and what happens when a run fails for good.
12. [Observability](/docs-markdown/labs/agents/observability): shows traces, usage and scores.

## Recipes

- [Support assistant](/docs-markdown/labs/agents/recipes/support-assistant): answers each ticket in its own thread and looks up orders.
- [Issue triage](/docs-markdown/labs/agents/recipes/issue-triage): labels new issues and links duplicates.
- [PR reviewer](/docs-markdown/labs/agents/recipes/pr-reviewer): checks out a pull request, runs its tests and reviews it.
- [Coding agent](/docs-markdown/labs/agents/recipes/coding-agent): changes a repository on a branch without holding the write token.
- [Scheduled watcher](/docs-markdown/labs/agents/recipes/scheduled-watcher): a weekday digest, as a plain function.
- [Lead and specialists](/docs-markdown/labs/agents/recipes/agent-teams): a lead that finds specialists and combines their answers.
- [MCP assistant](/docs-markdown/labs/agents/recipes/mcp-assistant): works in each person's own account on a remote MCP server.
- [Sandbox tools](/docs-markdown/labs/agents/recipes/sandbox-tools): answers by writing a script that calls your tools.

## Where to start

Follow the [Quick start](/docs-markdown/labs/agents/quick-start). [Project structure](/docs-markdown/labs/agents/structure) shows where agents, tools and sandboxes live, and the [Agents reference](/docs-markdown/labs/agents/reference) lists the agents API. Sandbox and tool exports are on [Tools and sandboxes reference](/docs-markdown/labs/agents/reference-sandboxes).