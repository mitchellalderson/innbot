-- Channels per organisation. Docs: https://developers.buffer.com/examples/get-channels.md
local gql = require("lib.gql")

-- Ids are inlined as GraphQL string literals, as in Buffer's examples (JSON string escaping is valid GraphQL).
local QUERY = "query { channels(input: { organizationId: %s }) { id name displayName service isQueuePaused } }"

return function()
  local out = {}
  for _, org in ipairs(gql.organizations()) do
    local d = gql.call(string.format(QUERY, innbot.json.encode(tostring(org.id))))
    for _, c in ipairs(d.channels or {}) do
      out[#out + 1] = { id = c.id, name = c.displayName or c.name, service = c.service, paused = c.isQueuePaused, organization_id = org.id, organization = org.name }
    end
  end
  return { channels = out }
end
