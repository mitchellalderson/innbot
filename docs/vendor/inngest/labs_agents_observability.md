# Observability

> See what an agent did, what it cost and how well it worked.

Every statement of a run is a row in its trace, and scores add numbers to those rows.

- **A row per statement.** Calls and reads. [Read a trace →](#read-a-trace)
- **Scores you don't write.** Time, tokens, failures. [Automatic scores →](#automatic-scores)
- **Scores you do.** From a handler or a tool. [Score outcomes →](#score-outcomes)
- **Progress as it happens.** `onTurn` after each turn. [Show progress →](/docs-markdown/labs/agents/models#progress-on-every-turn)

```typescript {{ title: "inngest/agents/support.ts" }}
import { agents } from "../client";
import { ticketOpened } from "../events";
import { claude } from "../models/claude";

export const support = agents.agent(
  {
    id: "support",
    triggers: [ticketOpened],
    thread: "event.data.ticket",
    model: claude,
    system: "You answer support questions.",
  },
  async ({ inbox, loop, score }) => {
    for await (const batch of inbox.batches()) {
      const result = await loop(batch);

      await score("answered", result.text.length > 0);

      await score("cost", result.usage.usd ?? 0);
    }
  },
);
```

- **score** (line 13): In the handler's argument and in every tool's context. [Score outcomes](#score-outcomes)

- **A yes or no** (line 17): A boolean or a finite number. [Score outcomes](#score-outcomes)

- **Usage** (line 19): Every loop result carries its tokens and dollars, when the model knows its own prices. `anthropic()` does. [Reference: models](/docs-markdown/labs/agents/reference#models)

The event is:

```typescript {{ title: "inngest/events.ts" }}
import { eventType } from "inngest";
import { z } from "zod";

export const ticketOpened = eventType("ticket/opened", {
  schema: z.object({ ticket: z.string(), text: z.string() }),
});
```

## Read a trace

A model call, a tool call and an inbox read are each one row. An inbox has one row for its whole life, with a tick for every message that arrived, read or not. [Inboxes →](/docs-markdown/labs/agents/inboxes)

an inbox row with three ticks, and the read row expanded to its messages

## Automatic scores

Every agent records model time, tokens, tool calls, folded messages, tool time and tool errors. They show on the trace and in function dashboards, and [agent evals](/docs-markdown/agent-evals/overview) compare variants with them. [Where scores appear →](/docs-markdown/agent-evals/scores#where-scores-appear)

## Score outcomes

`score(name, value)` from a tool's context lands on that tool call's row.

```typescript {{ title: "inngest/tools/escalate.ts" }}
import { tool } from "inngest/experimental";
import { z } from "zod";

export const escalate = tool.step({
  description: "Hands the thread to a person",
  input: z.object({ reason: z.string() }),
  run: async ({ reason }, { score }) => {
    await score("escalated", true);

    return `escalated: ${reason}`;
  },
});
```

An un-awaited score is still written before the run ends. Names can't start with `agent.`, which the automatic scores use.

Code anywhere in an agent run, such as a helper module, can import `score` from `inngest/experimental/agents`. It is the same function, found from the running agent. Pass a record to write several scores in one step: `score({ answered: true, cost: 0.02 })`. Inside a variant of an [experiment](/docs-markdown/agent-evals/overview), a score also credits that variant.

## Gotchas

- **A score in handler code is a step.** In a tool it adds none.
- **Keep score names stable.** A changed name is a separate series. [Scores →](/docs-markdown/agent-evals/scores)

## How it works

- A score on a call rides on its result, so replay never writes it twice.
- A score is best effort: a refused one logs a warning and the run goes on.

## Recipes and reference

- [Reference: the handler](/docs-markdown/labs/agents/reference#the-handler): `score()` beside the rest of the handler's argument.
- [Reference: scores](/docs-markdown/labs/agents/reference#scores)