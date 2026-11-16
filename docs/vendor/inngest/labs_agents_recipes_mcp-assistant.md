# MCP assistant

> An agent that works in each person's own account on a remote MCP server.

Each person signs in once, and the model never sees the link or a token.

```text
task/assigned   31   maya   What's in my Notion roadmap page?
To maya         Sign in to notion: https://mcp.notion.com/authorize?...
Run output      I sent Maya a link to connect Notion. Send the task again
                once she has.

(Maya signs in with Notion in the browser, and the task is sent again)
task/assigned   31   maya   What's in my Notion roadmap page?
Run output      Your roadmap has three items: ...
```

Screenshot needed: the sign-in message as your app delivers it, then the run's output.

## The code

Your app sends `task/assigned` with `inngest.send` when a task goes to a person.

```typescript {{ title: "inngest/events.ts" }}
import { eventType } from "inngest";
import { z } from "zod";

export const taskAssigned = eventType("task/assigned", {
  schema: z.object({ task: z.string(), user: z.string(), text: z.string() }),
});
```

```typescript {{ title: "inngest/tools/notion.ts" }}
import { tool } from "inngest/experimental";
import { chat } from "../lib/chat";
import { oauthStore } from "../lib/oauthStore";

export const notion = tool.mcp({
  id: "notion",
  url: "https://mcp.notion.com/mcp",
  auth: {
    oauth: {
      user: ({ event }) => {
        return (event?.data as { user: string }).user;
      },
      redirectUri: "https://app.acme.test/api/mcp/callback",
      onNeedsAuthorization: async ({ url, server, user }) => {
        await chat.send(user, `Sign in to ${server}: ${url}`);
      },
      store: oauthStore,
    },
  },
});
```

- **Server id** (line 5): Tokens are stored under this id. [Connect an MCP server](/docs-markdown/labs/agents/tools#someone-else-s-tools)

- **User** (lines 9-11): Names the person from the event that started the run. The tool is defined apart from any agent, so the event's data is `unknown` until you say its shape. [Sign in each person](/docs-markdown/labs/agents/reference-sandboxes#per-user-o-auth)

- **Redirect** (line 12): Where the server sends the person after they sign in. [Sign in each person](/docs-markdown/labs/agents/reference-sandboxes#per-user-o-auth)

- **The sign-in link** (lines 13-15): Runs inside the tool's step, so a replay doesn't send the link twice. Without it the person is never told, and the trace shows a warning. [Deliver the link](/docs-markdown/labs/agents/reference-sandboxes#deliver-the-link)

```typescript {{ title: "inngest/lib/chat.ts" }}
const api = "https://chat.acme.test/api";

export const chat = {
  send: async (user: string, text: string) => {
    const response = await fetch(`${api}/users/${user}/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.CHAT_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text }),
    });

    if (!response.ok) {
      throw new Error(`Message to ${user}: ${response.status}`);
    }
  },
};
```

```typescript {{ title: "inngest/agents/assistant.ts" }}
import { agents } from "../client";
import { taskAssigned } from "../events";
import { claude } from "../models/claude";
import { notion } from "../tools/notion";

export const assistant = agents.agent({
  id: "assistant",
  triggers: [taskAssigned],
  thread: "event.data.task",
  model: claude,
  system: "You do tasks in the person's Notion workspace.",
  tools: { notion },
});
```

- **Start from your event** (lines 8-9): Sending a task again lands on its thread, so the model remembers the first try. [Which conversation is this?](/docs-markdown/labs/agents/threads#which-conversation-is-this)

- **The MCP tools** (line 12): A person who hasn't connected gets the link from your hook, not from the model. [Sign in each person](/docs-markdown/labs/agents/reference-sandboxes#per-user-o-auth)

Per-user OAuth needs somewhere durable to keep each person's token — it has to survive restarts and be readable from both a tool call and this callback route. There's no KV service to lean on for that in this iteration, but the `McpOAuthStore` interface it would have plugged into still exists: three methods, and you implement them over whatever you already run. This is honest, not a workaround — the feature needs durable storage, so bring your own.

```typescript {{ title: "inngest/lib/oauthStore.ts" }}
import { createClient } from "redis";
import type { McpOAuthStore } from "inngest/experimental";

const redis = createClient({ url: process.env.OAUTH_REDIS_URL });
await redis.connect();

// Atomic compare-and-set with a Lua script: `expected: null` means "the key
// must not exist yet"; otherwise the current value must match exactly.
const cas = `
  local current = redis.call("GET", KEYS[1])
  if (ARGV[1] == "" and current == false) or current == ARGV[1] then
    return redis.call("SET", KEYS[1], ARGV[2]) and 1 or 0
  end
  return 0
`;

export const oauthStore: McpOAuthStore = {
  get: async (key) => {
    return await redis.get(key);
  },
  compareAndSet: async (key, expected, next) => {
    const result = await redis.eval(cas, {
      keys: [key],
      arguments: [expected ?? "", next],
    });

    return result === 1;
  },
  delete: async (key) => {
    await redis.del(key);
  },
};
```

```typescript {{ title: "app/api/mcp/callback/route.ts" }}
import { mcpCallback } from "inngest/experimental";
import { oauthStore } from "../../../../inngest/lib/oauthStore";

export const GET = mcpCallback({ store: oauthStore });
```

- **Callback** (line 3): Stores the token in your own store, encrypted with `MCP_OAUTH_ENCRYPTION_KEY`. There's no default any more — a store is required. [Add the callback route](/docs-markdown/labs/agents/reference-sandboxes#the-callback-route)

```typescript {{ title: "inngest/client.ts" }}
import { Inngest } from "inngest";
import { createAgents } from "inngest/experimental/agents";

export const inngest = new Inngest({ id: "mcp-assistant" });

export const agents = createAgents(inngest);
```

```typescript {{ title: "app/api/inngest/route.ts" }}
import { serve } from "inngest/next";
import { agents, inngest } from "../../../inngest/client";
import "../../../inngest/agents/assistant";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: agents.functions(),
});
```

The [model](/docs-markdown/labs/agents/quick-start#pick-a-model) is the quick start's.

## What it shows off

- [Per-person sign-in](/docs-markdown/labs/agents/reference-sandboxes#per-user-o-auth) lets each person work as themselves.
- [A hook for the link](/docs-markdown/labs/agents/reference-sandboxes#deliver-the-link) sends the sign-in link through your own code, never through the model.
- **Bring your own token store.** There's no default any more, so `oauthStore` implements the three-method `McpOAuthStore` interface over Redis you already run, shared between the tool and the callback route.

## Run it

Set the project up as in the [quick start](/docs-markdown/labs/agents/quick-start#install), in a Next.js app.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export OAUTH_REDIS_URL=redis://localhost:6379
export MCP_OAUTH_ENCRYPTION_KEY=$(openssl rand -base64 32)
export CHAT_TOKEN=...
npm run dev
```

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

`OAUTH_REDIS_URL` is required here: `oauthStore` holds the OAuth tokens in your own Redis, not Inngest's. Set `redirectUri` to your app's public address; a tunnel works for local runs. Send a task from the Dev Server's **Send event** button at [localhost:8288](http://localhost:8288), or from code:

```typescript {{ title: "scripts/assignTask.ts" }}
import { inngest } from "../inngest/client";

await inngest.send({
  name: "task/assigned",
  data: {
    task: "31",
    user: "maya",
    text: "What's in my Notion roadmap page?",
  },
});
```

The first run sends the link through `chat.send`. With no chat service yet, swap the `fetch` in `chat.send` for a `console.log` and open the link from the app's output. Sign in, then send the task again.

## Variations

- [A shared token](/docs-markdown/labs/agents/tools#secrets-stay-home) serves a server that has one: `auth: { bearer: secret("TOKEN") }`.
- [Disconnecting](/docs-markdown/labs/agents/reference-sandboxes#mcp) revokes one person's connection with `notion.disconnect(user)`.
- [A reply tool](/docs-markdown/labs/agents/recipes/support-assistant) like the Support assistant's `sendReply` sends the answer to the person instead of leaving it in the run's output.

## Learn more

- [Tools](/docs-markdown/labs/agents/tools)
- [Tools and sandboxes reference](/docs-markdown/labs/agents/reference-sandboxes)
- Next recipe: [Sandbox tools](/docs-markdown/labs/agents/recipes/sandbox-tools)