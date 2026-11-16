# Agents

> An agent is code Inngest runs for you, durably.

Inngest starts it, retries what fails and records every run. The sections below grow one agent, `hello`, from an id to a step that retries.

## Hello, agent

You want the smallest agent there is. Give it an id; the `agents` object comes from the client in the [quick start](/docs-markdown/labs/agents/quick-start#create-the-client).

```typescript
import { agents } from "../client";

export const hello = agents.agent({ id: "hello" });
```

Start it with `hello.start("Hi")`. The Dev Server shows one run, completed: its first row is the message, and it returns nothing. [Call it from code →](/docs-markdown/labs/agents/agent-teams#call-it-from-code)

## Give it a body

You want the agent to do something. Pass a handler as the second argument; what it returns is the run's output.

```typescript
export const hello = agents.agent({ id: "hello" }, async () => {
  return "I ran.";
});
```

## What started it

You want to read what was sent. Take `event` from the handler's argument.

```typescript
export const hello = agents.agent({ id: "hello" }, async ({ event }) => {
  return `You said: ${event.data.content}`;
});
```

`event` is exactly what was sent: `start("Hi")` sends the text as `event.data.content`. Open the trace's first row to see it.

## Other ways to start

You want CI to start it, not just a message. List its event type in `triggers`.

```typescript {{ title: "inngest/events.ts" }}
import { eventType } from "inngest";
import { z } from "zod";

const ciRun = z.object({ pr: z.number() });

export const ciFailed = eventType("ci/run.failed", { schema: ciRun });
```

```typescript
import { ciFailed } from "../events";

export const hello = agents.agent(
  { id: "hello", triggers: [ciFailed] },
  async ({ event }) => {
    if (event.is(ciFailed)) {
      return `CI failed on #${event.data.pr}`;
    }

    return "A message started thread.";
  },
);
```

- **Triggers** (line 4): Sending `ci/run.failed` starts a run. A message still does, though `event` is typed by `triggers` only. [Threads](/docs-markdown/labs/agents/threads#three-events-three-strangers)

- **event.is()** (line 6): Narrows `event` to one trigger's type. [Narrow an event with is()](/docs-markdown/durable-execution/guides-and-advanced/events-and-triggers/event-payloads-and-schemas#narrow-an-event-with-is)

A schedule is a trigger too: `{ cron: "0 9 * * *" }`.

## Steps

You want work that survives a flaky call without retry code. Wrap it in `step.run`.

```typescript {{ title: "inngest/lib/ci.ts" }}
export const fetchLog = async (pr: number) => {
  const response = await fetch(`https://ci.acme.test/prs/${pr}/log`);

  if (!response.ok) {
    throw new Error(`CI log for #${pr}: ${response.status}`);
  }

  return await response.text();
};
```

```typescript {{ title: "inngest/agents/hello.ts" }}
import { agents } from "../client";
import { ciFailed } from "../events";
import { fetchLog } from "../lib/ci";

export const hello = agents.agent(
  { id: "hello", triggers: [ciFailed] },
  async ({ event, step }) => {
    if (event.is(ciFailed)) {
      const log = await step.run("read the log", async () => {
        return await fetchLog(event.data.pr);
      });

      return log.split("\n")[0];
    }

    return "A message started thread.";
  },
);
```

- **step.run** (lines 9-11): If `fetchLog` throws, only this step retries. Finished steps return their saved result. [step.run](/docs-markdown/durable-execution/primitives/step-run)

Code outside a step runs again on every replay, so keep side effects inside steps.

## Recipes and reference

- [Quick start](/docs-markdown/labs/agents/quick-start)
- [Recipes](/docs-markdown/labs/agents/recipes)
- [Reference: the definition](/docs-markdown/labs/agents/reference#the-definition)
- [Reference: the handler](/docs-markdown/labs/agents/reference#the-handler)