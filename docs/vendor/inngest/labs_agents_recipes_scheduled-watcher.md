# Scheduled watcher

> A weekday digest that speaks up only when there is news.

It has no thread, inbox or card, so it is a plain function and not an agent. [Agent or plain function →](/docs-markdown/labs/agents/agent-teams#not-everything-is-an-agent)

```text
Mon 09:00   Watcher
            Stale pull requests in acme/app:
            #301 Add retries to webhooks, maya, idle 5 days
            #288 Bump vitest, dan, idle 4 days

Tue 09:00   (nothing posted: no pull request went stale)
```

Screenshot needed: the digest in the team channel.

## The code

There is no built-in store in this iteration, not even for a plain function — "what was already reported" is state you keep yourself, the same way you'd keep it without Inngest. `reportedStore` below is the smallest thing that works: swap it for whatever you already use (a table, a key in Redis, a row in your own database).

```typescript {{ title: "inngest/functions/watcher.ts" }}
import { inngest } from "../client";
import { claude } from "../models/claude";
import { findStalePulls } from "./findStalePulls";
import { postToSlack } from "./postToSlack";
import { reportedStore } from "./reportedStore";

export const watcher = inngest.createFunction(
  { id: "watcher", triggers: [{ cron: "TZ=UTC 0 9 * * 1-5" }] },
  async ({ step }) => {
    const seen = await step.run("seen", async () => {
      return await reportedStore.get();
    });

    const stale = await step.run("find-stale", async () => {
      return await findStalePulls(seen);
    });

    if (stale.length === 0) {
      return;
    }

    const digest = await step.run("digest", async () => {
      const { text } = await claude({
        system: "One line per pull request, oldest first, for the team.",
        prompt: JSON.stringify(stale),
      });

      return text ?? "";
    });

    await step.run("post", async () => {
      await postToSlack(digest);
    });

    const numbers = stale.map((pull) => {
      return pull.number;
    });

    await step.run("mark-reported", async () => {
      await reportedStore.add(numbers);
    });
  },
);
```

- **Run on a schedule** (line 8): A schedule is a trigger like any other. [Start a run](/docs-markdown/labs/agents/agents#other-ways-to-start)

- **Bring your own store** (lines 10-12): A plain function has no thread, so it has no `kv.thread` either. `reportedStore` is your own code, wrapped in a step so a replay doesn't call it twice. [Threads](/docs-markdown/labs/agents/threads#your-own-values)

- **The digest** (lines 19-26): A one-shot call isn't a step by itself, so it sits in one. [Call it once](/docs-markdown/labs/agents/models#ask-a-model)

- **Post, then mark** (lines 28-38): A failed post throws and the step retries. Pull requests are marked reported only after it succeeds. [Reliability](/docs-markdown/labs/agents/reliability)

```typescript {{ title: "inngest/functions/reportedStore.ts" }}
// The smallest thing that works. Swap this for your own database or cache:
// anything that can remember a set of numbers across invocations.
const reported = new Set<number>();

export const reportedStore = {
  get: async (): Promise<number[]> => {
    return [...reported];
  },
  add: async (numbers: number[]): Promise<void> => {
    for (const number of numbers) {
      reported.add(number);
    }
  },
};
```

```typescript {{ title: "inngest/functions/findStalePulls.ts" }}
export const findStalePulls = async (seen: number[]) => {
  const token = process.env.GITHUB_TOKEN;

  if (!token) {
    throw new Error("Set GITHUB_TOKEN");
  }

  const query = "state=open&sort=updated&direction=asc";

  const response = await fetch(
    `https://api.github.com/repos/acme/app/pulls?${query}`,
    { headers: { authorization: `Bearer ${token}` } },
  );

  if (!response.ok) {
    throw new Error(`GitHub ${response.status}: ${await response.text()}`);
  }

  const pulls = (await response.json()) as {
    number: number;
    title: string;
    updated_at: string;
    user: { login: string };
  }[];

  const cutoff = Date.now() - 3 * 86_400_000;

  return pulls
    .filter((pull) => {
      const stale = Date.parse(pull.updated_at) < cutoff;

      return stale && !seen.includes(pull.number);
    })
    .map((pull) => {
      return {
        number: pull.number,
        title: pull.title,
        author: pull.user.login,
        updated: pull.updated_at,
      };
    });
};
```

```typescript {{ title: "inngest/functions/postToSlack.ts" }}
export const postToSlack = async (text: string) => {
  const webhook = process.env.SLACK_WEBHOOK_URL;

  if (!webhook) {
    throw new Error("Set SLACK_WEBHOOK_URL");
  }

  const response = await fetch(webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });

  if (!response.ok) {
    throw new Error(`Slack answered ${response.status}`);
  }
};
```

```typescript {{ title: "inngest/serve.ts" }}
import { createServer } from "inngest/node";
import { inngest } from "./client";
import { watcher } from "./functions/watcher";

createServer({
  client: inngest,
  functions: [watcher],
}).listen(3000);
```

```typescript {{ title: "inngest/client.ts" }}
import { Inngest } from "inngest";

export const inngest = new Inngest({ id: "watcher" });
```

The [model](/docs-markdown/labs/agents/quick-start#pick-a-model) is the quick start's.

## What it shows off

- [A plain function](/docs-markdown/labs/agents/agent-teams#not-everything-is-an-agent) runs a schedule with steps and no agent.
- [One model call](/docs-markdown/labs/agents/models#ask-a-model) writes the digest inside a step.
- **Bring-your-own storage.** There is no store service in this iteration. An agent gets [`kv.thread`](/docs-markdown/labs/agents/threads#your-own-values), which is the thread's own state and nothing a plain function can reach; `reportedStore` is the shape to fill in with your own.
- [Retried steps](/docs-markdown/labs/agents/reliability) keep a failed post from being marked reported.

## Run it

Set the project up as in the [quick start](/docs-markdown/labs/agents/quick-start#install), plus a GitHub token and a Slack incoming webhook.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export GITHUB_TOKEN=ghp_...
export SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
npx tsx inngest/serve.ts
```

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

Invoke `watcher` from the Functions page at [localhost:8288](http://localhost:8288) to run it before 09:00. A second invoke in the same process posts nothing; `reportedStore`'s in-memory `Set` is only good for this walkthrough — a real deployment needs it backed by something that survives a restart.

## Variations

- [Agents](/docs-markdown/labs/agents/agents#other-ways-to-start) runs it hourly with `{ cron: "TZ=UTC 0 * * * *" }`.
- `reportedStore` backed by a real table can expire old entries on a schedule, so a PR reported weeks ago can go stale and get re-reported if it's still open.
- [Agent Teams](/docs-markdown/labs/agents/agent-teams) hands a digest that needs follow-up to an agent with `start()`.

## Learn more

- [Agents](/docs-markdown/labs/agents/agents)
- [Threads](/docs-markdown/labs/agents/threads)
- Next recipe: [Lead and specialists](/docs-markdown/labs/agents/recipes/agent-teams)