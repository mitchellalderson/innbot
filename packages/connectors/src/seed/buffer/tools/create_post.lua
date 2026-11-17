-- Queue or schedule a post. A write. Docs: https://developers.buffer.com/examples/create-scheduled-post.md
-- Values are inlined as GraphQL literals, as in Buffer's examples (JSON string escaping is valid GraphQL).
local gql = require("lib.gql")

local MUTATION = [[
mutation {
  createPost(input: { text: %s, channelId: %s, schedulingType: automatic, mode: %s%s }) {
    ... on PostActionSuccess { post { id text dueAt status } }
    ... on MutationError { message }
  }
}]]

return function(input)
  if type(input.channel_id) ~= "string" or input.channel_id == "" then error("channel_id is required") end
  if type(input.text) ~= "string" or input.text == "" then error("text is required") end
  local mode, due = "addToQueue", ""
  if type(input.due_at) == "string" and input.due_at ~= "" then
    if not input.due_at:match("^%d%d%d%d%-%d%d%-%d%dT%d%d:%d%d[%d:.]*Z$") then error("due_at must be a UTC ISO time like 2026-12-01T09:00:00Z") end
    mode, due = "customScheduled", ", dueAt: " .. innbot.json.encode(input.due_at)
  end
  local enc = innbot.json.encode
  local d = gql.call(string.format(MUTATION, enc(input.text), enc(input.channel_id), mode, due))
  local r = d.createPost or {}
  if r.message then error("Buffer said: " .. r.message) end
  local p = r.post or {}
  return { scheduled = true, id = p.id, due_at = p.dueAt, status = p.status }
end
