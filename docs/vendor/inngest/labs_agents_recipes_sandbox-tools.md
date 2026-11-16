# Sandbox tools

> An agent that answers by writing one script that calls your tools.

The model writes the script once, and each call it makes runs your tool as a step, so a failed call retries by itself.

```text
You      How many pull requests did each person open in acme/app?
analyst  maya 41, dan 27, priya 19, sam 8.
```

The model writes and runs a script like this in the sandbox:

```python
counts = {}
page = 1

while True:
    pulls = await tools.listPullRequests(repo="acme/app", page=page)

    if not pulls:
        break

    for pull in pulls:
        counts[pull["author"]] = counts.get(pull["author"], 0) + 1

    page += 1

print(counts)
```

Screenshot needed: the run's trace, with one step per `listPullRequests` call.

## The code

```typescript {{ title: "inngest/tools/listPullRequests.ts" }}
import { tool } from "inngest/experimental";
import { z } from "zod";

export const listPullRequests = tool.step({
  description: "List a page of pull requests, newest first",
  input: z.object({ repo: z.string(), page: z.number().default(1) }),
  run: async ({ repo, page }) => {
    const token = process.env.GITHUB_TOKEN;

    if (!token) {
      throw new Error("Set GITHUB_TOKEN");
    }

    const base = `https://api.github.com/repos/${repo}/pulls`;
    const query = `state=all&per_page=100&page=${page}`;

    const response = await fetch(`${base}?${query}`, {
      headers: { authorization: `Bearer ${token}` },
    });

    if (!response.ok) {
      throw new Error(`GitHub ${response.status}: ${await response.text()}`);
    }

    const pulls = (await response.json()) as {
      number: number;
      user: { login: string };
    }[];

    return pulls.map((pull) => {
      return { number: pull.number, author: pull.user.login };
    });
  },
});
```

```typescript {{ title: "inngest/sandboxes/analysis.ts" }}
import { sandbox } from "inngest/experimental/agents";
import { listPullRequests } from "../tools/listPullRequests";

const { run, runCode } = sandbox.tools;

export const analysis = sandbox({
  id: "analysis",
  tools: {
    run,
    runCode: runCode.with({ tools: { listPullRequests } }),
  },
});
```

- **Tools for the script** (line 10): The script calls `tools.listPullRequests(...)`. The model never sees it as a tool of its own; `runCode`'s description lists it. [Let code call your tools](/docs-markdown/labs/agents/calling-home#the-model-writes-code)

```typescript {{ title: "inngest/agents/analyst.ts" }}
import { invoke } from "inngest";
import { z } from "zod";
import { agents } from "../client";
import { claude } from "../models/claude";
import { analysis } from "../sandboxes/analysis";

export const analyst = agents.agent({
  id: "analyst",
  triggers: [invoke(z.object({ question: z.string() }))],
  model: claude,
  system:
    "Answer with one analysis_runCode script that loops over every page.",
  sandboxes: { analysis },
});
```

- **Listed sandbox** (line 13): The model gets `analysis_runCode`, and `analysis_run` for the shell. Each tool's key in the sandbox's `tools` is the second half of its name. [Give the agent a sandbox](/docs-markdown/labs/agents/sandboxes#a-sandbox)

```typescript {{ title: "inngest/serve.ts" }}
import { createServer } from "inngest/node";
import { agents, inngest } from "./client";
import "./agents/analyst";

createServer({
  client: inngest,
  functions: agents.functions(),
}).listen(3000);
```

The [model](/docs-markdown/labs/agents/quick-start#pick-a-model) is the quick start's, and [the client](/docs-markdown/labs/agents/structure#the-client) adds `sandboxMiddleware()`.

## What it shows off

- [Code that calls tools](/docs-markdown/labs/agents/calling-home#the-model-writes-code) makes many calls in one model turn.
- [Tools](/docs-markdown/labs/agents/calling-home#the-keys-stay-home) keep the GitHub token in your app, never in the sandbox.
- [A typed input](/docs-markdown/labs/agents/agent-teams#a-second-agent) starts an agent with no handler.

## Run it

Set the project up as in the [quick start](/docs-markdown/labs/agents/quick-start#install), with Sandboxes.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export GITHUB_TOKEN=ghp_...
npx tsx inngest/serve.ts
```

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

At [localhost:8288](http://localhost:8288), invoke `analyst` with `{ "question": "How many pull requests did each person open in acme/app?" }`. The run shows one `analysis_runCode` call and a step for every `listPullRequests` call inside it.

## Variations

- [Group tools](/docs-markdown/labs/agents/reference-sandboxes#tools) can run for hours with `waits: true`.
- [Your own scripts](/docs-markdown/labs/agents/calling-home#your-own-scripts) call the same tools with `sandboxes.analysis.commands.run` and `{ tools }`.
- [Other agents](/docs-markdown/labs/agents/agent-discovery) are in reach of the script too (experimental): with discovery on, the default, it can call `tools.list_agents(...)` and `tools.start_agent(...)` like the model does. `discovery: false` removes them.

## Learn more

- [Sandboxes](/docs-markdown/labs/agents/sandboxes)
- [Tools](/docs-markdown/labs/agents/tools)
- [All recipes](/docs-markdown/labs/agents/recipes)