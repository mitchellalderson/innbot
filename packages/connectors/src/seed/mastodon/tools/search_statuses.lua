-- Search posts on this instance. Docs: https://docs.joinmastodon.org/methods/search/#v2
local m = require("lib.mastodon")

return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local data = innbot.http.get_json(m.base .. "/api/v2/search", {
    credential = "MASTODON_ACCESS_TOKEN",
    query = { q = q, type = "statuses", limit = math.max(1, math.min(tonumber(input.limit) or 20, 40)) },
  })
  local out = {}
  for _, s in ipairs(data.statuses or {}) do out[#out + 1] = m.status(s) end
  return { query = q, posts = out }
end
