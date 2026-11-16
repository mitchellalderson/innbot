# Coding agent

> An agent that changes a repository on a branch and never holds the write token.

Ask for a change in plain words and get a branch your policy allowed.

```text
request-change   acme/web   "Fix the off-by-one in pagination"

  coder  work_run   sed -i 's/offset + 1/offset/' src/pagination.ts
  coder  work_run   npm test                  58 passed
  coder  work_push  agent/fix-pagination-offset

Returned: Pushed agent/fix-pagination-offset. The tests pass.
```

Screenshot needed: the run's trace in the Dev Server.

## The code

```typescript {{ title: "inngest/sandboxes/work.ts" }}
import { secret } from "inngest/experimental";
import { sandbox } from "inngest/experimental/agents";

export const work = sandbox({
  id: "work",
  repo: ({ event }) => {
    const { repo } = event.data as { repo: string };

    return {
      url: `https://github.com/${repo}`,
      auth: {
        read: secret("GITHUB_READ_TOKEN"),
        write: secret("GITHUB_WRITE_TOKEN"),
      },
      policy: (push) => {
        if (!push.branch?.startsWith("agent/")) {
          return { refuse: "Branches for the agent start with agent/" };
        }

        const touched = push.paths.filter((path) => {
          return path.startsWith(".github/");
        });

        if (touched.length > 0) {
          return { refuse: `Not allowed to change ${touched.join(", ")}` };
        }
      },
    };
  },
});
```

- **The repository** (lines 6-10): A function of the event, so the sandbox clones the repository each request names. A sandbox is defined apart from any agent, so `event.data` is `unknown` until you say its shape. [Reference: repos](/docs-markdown/labs/agents/reference-sandboxes#repos)

- **Two tokens** (lines 11-14): The checkout uses the read token and the push the write token, which stays in your app. [Check out a repo](/docs-markdown/labs/agents/sandboxes#a-repo)

- **Push policy** (lines 15-27): Sees the branch and the changed files before anything is pushed, and can refuse. The model reads a refusal and can fix the branch. [Push a branch](/docs-markdown/labs/agents/sandboxes#a-repo)

```typescript {{ title: "inngest/agents/coder.ts" }}
import { invoke } from "inngest";
import { z } from "zod";
import { agents } from "../client";
import { claude } from "../models/claude";
import { work } from "../sandboxes/work";

export const changeRequest = z.object({ repo: z.string(), task: z.string() });

export const coder = agents.agent({
  id: "coder",
  triggers: [invoke(changeRequest)],
  model: claude,
  system:
    "Work on a branch named agent/<name>, run tests, push, say which branch.",
  sandboxes: { work },
});
```

- **A typed input** (line 11): Callers send `{ repo, task }`, checked against this schema. [Take a typed input](/docs-markdown/labs/agents/agent-teams#a-second-agent)

- **The sandbox** (line 15): The model gets `work_run` and `work_push`. The sandbox starts on first use. [A sandbox](/docs-markdown/labs/agents/sandboxes#a-sandbox)

```typescript {{ title: "inngest/functions/requestChange.ts" }}
import { invoke } from "inngest";
import { inngest } from "../client";
import { changeRequest, coder } from "../agents/coder";

export const requestChange = inngest.createFunction(
  { id: "request-change", triggers: [invoke(changeRequest)] },
  async ({ event }) => {
    return await coder.start(event.data).result();
  },
);
```

- **Start and wait** (line 8): `result()` resolves with the agent's answer as soon as it has given it. [Wait for the result](/docs-markdown/labs/agents/agent-teams#call-it-from-code)

```typescript {{ title: "inngest/serve.ts" }}
import { createServer } from "inngest/node";
import { agents, inngest } from "./client";
import { requestChange } from "./functions/requestChange";

createServer({
  client: inngest,
  functions: [...agents.functions(), requestChange],
}).listen(3000);
```

The [model](/docs-markdown/labs/agents/quick-start#pick-a-model) is the quick start's, and [the client](/docs-markdown/labs/agents/structure#the-client) adds `sandboxMiddleware()`. Importing `requestChange` imports the agent, so `agents.functions()` includes it.

## What it shows off

- [A repository in the sandbox](/docs-markdown/labs/agents/reference-sandboxes#repos) is the one the request names.
- [A push policy](/docs-markdown/labs/agents/sandboxes#a-repo) lets your code decide what may leave the sandbox.
- [A typed input](/docs-markdown/labs/agents/agent-teams#a-second-agent) gives callers a checked request.
- [Start and wait](/docs-markdown/labs/agents/agent-teams#call-it-from-code) is one line in a plain function.

## Run it

Set the project up as in the [quick start](/docs-markdown/labs/agents/quick-start#install), with Sandboxes.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export GITHUB_READ_TOKEN=ghp_...
export GITHUB_WRITE_TOKEN=ghp_...
npx tsx inngest/serve.ts
```

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

At [localhost:8288](http://localhost:8288), open `request-change`, choose **Invoke** and send `{ "repo": "acme/web", "task": "Fix the off-by-one in pagination" }`. The run returns the summary.

## Variations

- [Lead and specialists](/docs-markdown/labs/agents/recipes/agent-teams) lets a lead agent call it.
- [`sandbox()`](/docs-markdown/labs/agents/reference-sandboxes#sandbox) installs dependencies once with `setup`.
- [Reliability](/docs-markdown/labs/agents/reliability#cap-turns) caps a request's turns with `maxTurns`.

## Learn more

- [Sandboxes](/docs-markdown/labs/agents/sandboxes)
- [Agent Teams](/docs-markdown/labs/agents/agent-teams)
- Next recipe: [Scheduled watcher](/docs-markdown/labs/agents/recipes/scheduled-watcher)