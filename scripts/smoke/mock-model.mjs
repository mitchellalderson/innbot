// A tiny OpenAI-compatible model for the smoke test: canned replies, no network.
//   GET  /v1/models            one model, "smoke-model"
//   POST /v1/chat/completions  streaming or not, with tools or a JSON schema
// Agent turns (requests with tools):
//   last message is a tool result        → "Smoke: the tool ran."
//   user said "smoke: use a tool"        → one call to memory_search (or the first tool)
//   user said "smoke: hand off"          → one call to delegate, to Scout
//   user said "smoke: child task"        → "Smoke child report." (what the teammate answers)
//   user said "smoke: slow"              → answers after SLOW_MS (so a message can arrive mid-run)
//   user said "smoke: fail"              → HTTP 400 (the run fails and says so)
//   user said "smoke: hold"              → answers after HOLD_MS (so Stop can be tested)
//   anything else                        → "Smoke answer."
// One-shot calls with a JSON schema (routing, memory sweep, summaries) get the smallest valid object.
import { createServer } from "node:http";

export const HOLD_MS = 20_000;
const SLOW_MS = 2_500;

/** The smallest value that satisfies a JSON Schema (enough for the server's one-shot calls). */
export const exampleOf = (schema) => {
  if (!schema || typeof schema !== "object") return null;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (Array.isArray(schema.anyOf)) return exampleOf(schema.anyOf.find((s) => s.type !== "null") ?? schema.anyOf[0]);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  if (type === "object" || schema.properties) {
    const out = {};
    for (const key of schema.required ?? Object.keys(schema.properties ?? {})) out[key] = exampleOf(schema.properties?.[key]);
    return out;
  }
  if (type === "array") return [];
  if (type === "string") return "ok";
  if (type === "number" || type === "integer") return schema.minimum ?? 0;
  if (type === "boolean") return false;
  return null;
};

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p.text ?? "").join("\n") : "");

const reply = (body) => {
  const messages = body.messages ?? [];
  const last = messages[messages.length - 1];
  const tools = body.tools ?? [];
  const schema = body.response_format?.json_schema?.schema;
  if (!tools.length) {
    // One-shot JSON: the schema rides in response_format, or only in the system prompt.
    const sys = textOf(messages.find((m) => m.role === "system")?.content);
    const inline = sys.match(/JSON Schema[^\n]*:\n([\s\S]+)$/);
    let s = schema;
    if (!s && inline) {
      try {
        s = JSON.parse(inline[1]);
      } catch {}
    }
    return { content: s ? JSON.stringify(exampleOf(s)) : "Smoke summary." };
  }
  if (last?.role === "tool") return { content: "Smoke: the tool ran." };
  const said = [...messages].reverse().find((m) => m.role === "user");
  const text = textOf(said?.content);
  if (text.includes("smoke: use a tool")) {
    const tool = tools.find((t) => t.function.name === "memory_search") ?? tools[0];
    const args = tool.function.name === "memory_search" ? { query: "smoke" } : exampleOf(tool.function.parameters);
    return { toolCalls: [{ id: `call_${Date.now()}`, name: tool.function.name, args: JSON.stringify(args) }] };
  }
  if (text.includes("smoke: hand off")) {
    return { toolCalls: [{ id: `call_${Date.now()}`, name: "delegate", args: JSON.stringify({ agent: "@scout", brief: "smoke: child task" }) }] };
  }
  if (text.includes("smoke: child task")) return { content: "Smoke child report." };
  if (text.includes("smoke: fail")) return { fail: true };
  if (text.includes("smoke: slow")) return { content: "Smoke: slow answer.", holdMs: SLOW_MS };
  if (text.includes("smoke: hold")) return { content: "Smoke: held answer.", holdMs: HOLD_MS };
  return { content: "Smoke answer." };
};

const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

export const startMockModel = (port = 0) =>
  new Promise((resolve) => {
    const calls = [];
    const server = createServer(async (req, res) => {
      if (req.method === "GET" && req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "smoke-model" }] }));
      }
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        res.writeHead(404);
        return res.end();
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const r = reply(body);
      const said = textOf([...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content);
      calls.push({ tools: (body.tools ?? []).map((t) => t.function.name), said, reply: r });
      if (process.env.SMOKE_VERBOSE) console.log(`[mock] stream=${!!body.stream} tools=${(body.tools ?? []).length} → ${JSON.stringify(r).slice(0, 160)}`);
      if (r.fail) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Smoke: the model refused." } }));
      }
      if (r.holdMs) await new Promise((ok) => setTimeout(ok, r.holdMs));
      const toolCalls = (r.toolCalls ?? []).map((c, index) => ({ index, id: c.id, type: "function", function: { name: c.name, arguments: c.args } }));
      const finish = toolCalls.length ? "tool_calls" : "stop";
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        send({ model: "smoke-model", choices: [{ index: 0, delta: { role: "assistant", ...(r.content ? { content: r.content } : {}), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }] });
        send({ model: "smoke-model", choices: [{ index: 0, delta: {}, finish_reason: finish }], usage });
        res.write("data: [DONE]\n\n");
        return res.end();
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "smoke-model",
          choices: [{ index: 0, message: { role: "assistant", content: r.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls.map(({ index, ...c }) => c) } : {}) }, finish_reason: finish }],
          usage,
        }),
      );
    });
    server.listen(port, "127.0.0.1", () => resolve({ server, port: server.address().port, calls }));
  });
