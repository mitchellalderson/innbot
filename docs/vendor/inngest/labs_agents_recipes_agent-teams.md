# Lead and specialists

> A lead that finds the right specialists by what they do, hands each its part and combines the answers.

The point of this recipe isn't a hierarchy with special powers at the top — it's that agents can find each other and work together without ever being wired together in code. "Team" here means two things, and nothing more: lineage (the lead started these two, so it can talk to them and wait on them) and discovery (the lead found them by reading their cards, not by importing them).

```text
You         What does HTTP 429 mean? Then write a fetch wrapper
            that waits and retries on it.

lead        list_agents: researcher, coder
lead        start_agent researcher: What does HTTP 429 mean?
lead        start_agent coder: Write fetchWithRetry for Retry-After.
researcher  finished: Too Many Requests. Wait for Retry-After.
coder       finished: Wrote and ran fetchWithRetry.ts. Its test passes.

lead        429 means Too Many Requests. Here is fetchWithRetry: ...
```

Screenshot needed: the lead's run beside both specialists' runs.

## The code

```typescript {{ title: "inngest/agents/researcher.ts" }}
import { agents } from "../client";
import { claude } from "../models/claude";

export const researcher = agents.agent({
  id: "researcher",
  model: claude,
  system:
    "Answer in five sentences or fewer, and say what you are unsure of.",
  card: {
    description: "Answers a factual question",
    capabilities: ["general research", "fact-checking"],
  },
});
```

- **Card** (lines 10-11): `capabilities` is what the lead's model matches against — when to pick this agent, not what it has. Agents in the lead's own app are found at once. [Publish a card](/docs-markdown/labs/agents/agent-discovery#a-card)

```typescript {{ title: "inngest/sandboxes/work.ts" }}
import { sandbox } from "inngest/experimental/agents";

export const work = sandbox({ id: "work" });
```

```typescript {{ title: "inngest/agents/coder.ts" }}
import { agents } from "../client";
import { claude } from "../models/claude";
import { work } from "../sandboxes/work";

export const coder = agents.agent({
  id: "coder",
  model: claude,
  system: "Write the code, run it and its tests, then say what you ran.",
  sandboxes: { work },
  card: {
    description: "Writes and tests code in a sandbox",
    capabilities: ["writing code", "running tests"],
  },
});
```

```typescript {{ title: "inngest/agents/lead.ts" }}
import { invoke } from "inngest";
import { z } from "zod";
import { agents } from "../client";
import { claude } from "../models/claude";

export const teamRequest = z.object({
  request: z.string(),
  requestedBy: z.string().optional(),
});

export const lead = agents.agent({
  id: "lead",
  triggers: [invoke(teamRequest)],
  model: claude,
  system: "Find specialists, start them, then combine their results.",
  discovery: {
    prepare: ({ input, event }) => {
      return { ...input, requestedBy: event.data.requestedBy };
    },
  },
});
```

- **invoke()** (lines 7-10): Checks what callers send, and goes on the agent's card. [Take a typed input](/docs-markdown/labs/agents/agent-teams#a-second-agent)

- **Discovery** (line 15): The lead has `list_agents` and `start_agent` by default. Each result comes back as an `agent/finished` message. [Find agents](/docs-markdown/labs/agents/agent-discovery#finding)

- **discovery.prepare** (lines 16-20): The model never sees or sets `requestedBy` — it's filled in by the host before every `start_agent` call the lead's model makes, from whoever actually called the lead. Neither specialist has to trust the model to pass caller identity through honestly. [Reference: discovery.prepare](/docs-markdown/labs/agents/reference#turn-discovery-off)

```typescript {{ title: "inngest/functions/askTeam.ts" }}
import { invoke } from "inngest";
import { lead, teamRequest } from "../agents/lead";
import { inngest } from "../client";

export const askTeam = inngest.createFunction(
  { id: "ask-team", triggers: [invoke(teamRequest)] },
  async ({ event }) => {
    return await lead.start(event.data).result();
  },
);
```

- **Start and wait** (line 8): `result()` resolves with the lead's answer, given once the specialists it started with `start_agent` have finished. [Wait for the result](/docs-markdown/labs/agents/agent-teams#call-it-from-code)

```typescript {{ title: "inngest/serve.ts" }}
import { createServer } from "inngest/node";
import { agents, inngest } from "./client";
import "./agents/coder";
import "./agents/lead";
import "./agents/researcher";
import { askTeam } from "./functions/askTeam";

createServer({
  client: inngest,
  functions: [...agents.functions(), askTeam],
}).listen(3000);
```

```typescript {{ title: "inngest/client.ts" }}
import { Inngest } from "inngest";
import { sandboxMiddleware } from "inngest/experimental";
import { createAgents } from "inngest/experimental/agents";

export const inngest = new Inngest({
  id: "agent-teams",
  middleware: [sandboxMiddleware()],
});

export const agents = createAgents(inngest);
```

The [model](/docs-markdown/labs/agents/quick-start#pick-a-model) is the quick start's.

## What it shows off

- [Agent discovery](/docs-markdown/labs/agents/agent-discovery#finding) lets the lead find specialists by `capabilities`, with no imports between them.
- [Start and wait](/docs-markdown/labs/agents/agent-teams#call-it-from-code) lets a plain function wait for the lead's answer.
- [`discovery.prepare`](/docs-markdown/labs/agents/reference#turn-discovery-off) injects the caller's identity into every start, without the model's cooperation.
- [`limits.depth`](/docs-markdown/labs/agents/reliability#cap-delegation-depth) bounds how many more levels a specialist could start below itself, if it chose to.
- [A sandbox](/docs-markdown/labs/agents/sandboxes) gives the coder a machine to run its code.

## Run it

Set the project up as in the [quick start](/docs-markdown/labs/agents/quick-start#install), with Sandboxes for the coder.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
npx tsx inngest/serve.ts
```

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

At [localhost:8288](http://localhost:8288), open `ask-team`, choose **Invoke** and send `{ "request": "What does HTTP 429 mean? Then write a retrying fetch.", "requestedBy": "maya" }`. `ask-team` returns the combined answer; open the lead's run to see its searches and both `start_agent` calls, and open a specialist's run to see `requestedBy: "maya"` arrive in its input even though the lead's model never wrote it there.

## Variations

- [`discovery.agents`](/docs-markdown/labs/agents/agent-discovery#who-it-may-start) limits who the lead may find and start — useful once there are specialists the lead shouldn't reach for.
- [Reports](/docs-markdown/labs/agents/agent-teams#reports-along-the-way) let the lead ask each specialist for typed updates while it works, instead of waiting for one `agent/finished` at the end.
- [`share: "team"`](/docs-markdown/labs/agents/agent-discovery#who-can-find-it) lets other apps find the researcher once its card refreshes.

## Learn more

- [Agent Teams](/docs-markdown/labs/agents/agent-teams)
- [Agent discovery](/docs-markdown/labs/agents/agent-discovery)
- Next recipe: [MCP assistant](/docs-markdown/labs/agents/recipes/mcp-assistant)