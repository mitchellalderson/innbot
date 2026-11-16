# Calling home

> Let a script in the sandbox call your tools, each call a step in your app.

The model can write one script instead of taking many turns, and your tools' credentials stay out of the machine. This page adds that to the PR helper, built up through [Threads](/docs-markdown/labs/agents/threads), [Inboxes](/docs-markdown/labs/agents/inboxes), [Models](/docs-markdown/labs/agents/models), [Tools](/docs-markdown/labs/agents/tools), [Skills](/docs-markdown/labs/agents/skills) and [Sandboxes](/docs-markdown/labs/agents/sandboxes).

## The model writes code

You want the model to read the CI log of every open pull request without a turn for each. List `runCode` on the sandbox and give it your `readLog` tool.

```typescript {{ title: "inngest/sandboxes/work.ts" }}
import { secret } from "inngest/experimental";
import { sandbox } from "inngest/experimental/agents";
import { readLog } from "../tools/readLog";

const { run, runCode } = sandbox.tools;

export const work = sandbox({
  id: "work",
  repo: {
    url: "https://github.com/acme/web",
    auth: {
      read: secret("GITHUB_READ_TOKEN"),
      write: secret("GITHUB_WRITE_TOKEN"),
    },
    policy: (push) => {
      if (push.branch === "main") {
        return { refuse: "Never push to main" };
      }
    },
  },
  tools: { run, runCode: runCode.with({ tools: { readLog } }) },
});
```

- **Tools for scripts** (line 21): The model gets `work_runCode` beside `work_run`. A script calls each tool by its key in the record, as `tools.readLog(...)`, and the tool's description lists them for the model. [Reference: code tools](/docs-markdown/labs/agents/reference-sandboxes#code-tools)

The model writes one script and runs it with `work_runCode`:

```python {{ title: "A script the model writes" }}
failing = []

for pr in [41, 42, 43, 44, 45]:
    log = await tools.readLog(pr=pr)

    if "FAIL" in log:
        failing.append(pr)

print(failing)
```

Each `readLog` is a step in your trace.

The script also gets the agent's own tools with no setup (experimental): `tools.list_agents`, `describe_agent`, `start_agent`, `message_agent`, `stop_agent` and `agent_result`, which waits for a started agent to finish. A run that owes [reports](/docs-markdown/labs/agents/agent-teams) gets `tools.report` too. The same rules apply as for the model, `discovery: false` removes the agent tools, and a tool you give under the same name wins.

The tool and the CI helper are as [Tools](/docs-markdown/labs/agents/tools) left them:

```typescript {{ title: "inngest/lib/ci.ts" }}
export const fetchLog = async (pr: number) => {
  const response = await fetch(`https://ci.acme.test/prs/${pr}/log`);

  if (!response.ok) {
    throw new Error(`CI log for #${pr}: ${response.status}`);
  }

  return await response.text();
};
```

```typescript {{ title: "inngest/tools/readLog.ts" }}
import { tool } from "inngest/experimental";
import { z } from "zod";
import { fetchLog } from "../lib/ci";

export const readLog = tool.step({
  description: "Reads the CI log of a pull request",
  input: z.object({ pr: z.number() }),
  run: async ({ pr }) => {
    return await fetchLog(pr);
  },
});
```

## Your scope, from its code

You want the script to do what only your run can, such as commenting on the PR. Make the tool inside the handler.

```typescript {{ title: "inngest/agents/prHelper.ts" }}
import { tool } from "inngest/experimental";
import { skills } from "inngest/experimental/agents";
import { z } from "zod";
import { agents } from "../client";
import { ciFailed, ciPassed, deployed, prComment, prOpened } from "../events";
import { gh } from "../lib/github";
import { claude } from "../models/claude";
import { work } from "../sandboxes/work";
import { comment } from "../tools/comment";
import { readLog } from "../tools/readLog";

const triggers = [
  prOpened,
  prComment,
  ciFailed,
  { event: deployed, thread: "event.data.pull" },
];

export const prHelper = agents.agent(
  {
    id: "pr-helper",
    triggers,
    thread: "event.data.pr",
    inbox: [ciPassed],
    model: claude,
    system: "You help with pull requests on acme/web.",
    tools: { readLog, comment },
    sandboxes: { work },
    skills: [skills.folder("./skills")],
  },
  async ({ inbox, loop, thread, step }) => {
    const note = tool.step({
      description: "Leaves a note on this PR",
      input: z.object({ text: z.string() }),
      run: async ({ text }) => {
        await gh.comment(Number(thread.key), text);

        return "noted";
      },
    });

    for await (const batch of inbox.batches({ max: 20 })) {
      const result = await loop(batch, { tools: { note } });

      await step.run("comment", async () => {
        return await gh.comment(Number(thread.key), result.text);
      });
    }
  },
);
```

- **A tool made in the handler** (lines 33-41): Its body can use `thread` and your variables. It runs as a durable step, so its comment happens once. [Tools](/docs-markdown/labs/agents/tools)

- **Per-call tools** (line 44): Added to the agent's tools for this call. A script in the sandbox calls it by the same name. [Reference: tools passed to a loop](/docs-markdown/labs/agents/reference#tools-passed-to-a-loop)

The script can also comment on the PR:

```python {{ title: "A script that calls note" }}
log = await tools.readLog(pr=42)

if "FAIL" in log:
    await tools.note(text="The checkout test is failing.")
```

The events, the client with its `sandboxMiddleware()`, and the GitHub client with its `comment` tool are as [Threads](/docs-markdown/labs/agents/threads), [Inboxes](/docs-markdown/labs/agents/inboxes), [Sandboxes](/docs-markdown/labs/agents/sandboxes#a-sandbox) and [Tools](/docs-markdown/labs/agents/tools#your-own-git-hub-tools) left them:

```typescript {{ title: "inngest/events.ts" }}
import { eventType } from "inngest";
import { z } from "zod";

const ciRun = z.object({ pr: z.number() });

export const prOpened = eventType("pr/opened", {
  schema: z.object({ pr: z.number(), author: z.string() }),
});

export const prComment = eventType("pr/comment", {
  schema: z.object({ pr: z.number(), author: z.string(), body: z.string() }),
});

export const ciFailed = eventType("ci/run.failed", { schema: ciRun });

export const ciPassed = eventType("ci/run.passed", { schema: ciRun });

export const deployed = eventType("deploy/finished", {
  schema: z.object({ env: z.string(), pull: z.number() }),
});
```

```typescript {{ title: "inngest/client.ts" }}
import { Inngest } from "inngest";
import { sandboxMiddleware } from "inngest/experimental";
import { createAgents } from "inngest/experimental/agents";

export const inngest = new Inngest({
  id: "acme-web",
  middleware: [sandboxMiddleware()],
});

export const agents = createAgents(inngest);
```

```typescript {{ title: "inngest/lib/github.ts" }}
const api = "https://api.github.com/repos/acme/web";

export const gh = {
  comment: async (pr: number, body: string) => {
    const response = await fetch(`${api}/issues/${pr}/comments`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      },
      body: JSON.stringify({ body }),
    });

    if (!response.ok) {
      throw new Error(`Comment on #${pr}: ${response.status}`);
    }

    return await response.json();
  },
};
```

```typescript {{ title: "inngest/tools/comment.ts" }}
import { tool } from "inngest/experimental";
import { z } from "zod";
import { gh } from "../lib/github";

export const comment = tool.step({
  description: "Comments on a pull request",
  input: z.object({ pr: z.number(), body: z.string() }),
  run: async ({ pr, body }) => {
    return await gh.comment(pr, body);
  },
});
```

## The keys stay home

You want a script to use a credential without being handed it. `note` comments with your app's GitHub token and `readLog` reads CI with yours, so the script sees only what they return.

Only the checkout's read token and any `sandbox({ secrets })` values enter the sandbox; the write token stays on your host. [Reference: secrets →](/docs-markdown/labs/agents/reference-sandboxes#secrets)

## Your own scripts

You want to call the same tools from a script you wrote. Run it from [your handler's sandbox](/docs-markdown/labs/agents/sandboxes#a-sandbox-for-your-code) and pass the tools to the command.

```typescript
await sandboxes.work.commands.run("triage", "node triage.cjs", {
  tools: { readLog, note },
});
```

```js {{ title: "triage.cjs" }}
const { tools } = require("inngest_tools");

const main = async () => {
  const log = await tools.readLog({ pr: 42 });

  if (log.includes("FAIL")) {
    await tools.note({ text: "The checkout test is failing." });
  }
};

main();
```

The script finds the tools in `inngest_tools` by the names in the record. In Python, import them with `from inngest_tools import tools`. [Tools and code mode →](/docs-markdown/sandboxes/features/tools)

## Recipes and reference

- [Sandbox tools](/docs-markdown/labs/agents/recipes/sandbox-tools)
- [Tools](/docs-markdown/labs/agents/tools)
- [Sandboxes](/docs-markdown/labs/agents/sandboxes)
- [Reference: tools and sandboxes](/docs-markdown/labs/agents/reference-sandboxes#tools)