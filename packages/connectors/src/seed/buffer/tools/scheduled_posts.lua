-- Posts waiting to go out. Docs: https://developers.buffer.com/examples/get-scheduled-posts.md
local gql = require("lib.gql")

local QUERY = [[
query {
  posts(first: %d, input: { organizationId: %s, sort: [{ field: dueAt, direction: asc }], filter: { status: [scheduled] } }) {
    edges { node { id text dueAt status channelId } }
  }
}]]

return function(input)
  local org = input.organization_id
  if type(org) ~= "string" or org == "" then
    local orgs = gql.organizations()
    if not orgs[1] then error("No Buffer organisation found") end
    org = orgs[1].id
  end
  local d = gql.call(string.format(QUERY, math.max(1, math.min(math.floor(tonumber(input.limit) or 20), 100)), innbot.json.encode(org)))
  local out = {}
  for _, e in ipairs(((d.posts or {}).edges) or {}) do
    local p = e.node or {}
    out[#out + 1] = { id = p.id, text = p.text, due_at = p.dueAt, status = p.status, channel_id = p.channelId }
  end
  return { organization_id = org, posts = out }
end
