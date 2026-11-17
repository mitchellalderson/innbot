-- Public posts with a hashtag. Docs: https://docs.joinmastodon.org/methods/timelines/#tag
local m = require("lib.mastodon")

return function(input)
  local tag = tostring(input.hashtag or ""):gsub("^#", "")
  if not tag:match("^[%w_]+$") then error("hashtag must be letters, digits or underscores") end
  local data = innbot.http.get_json(m.base .. "/api/v1/timelines/tag/" .. tag, {
    credential = "MASTODON_ACCESS_TOKEN",
    query = { limit = math.max(1, math.min(tonumber(input.limit) or 20, 40)) },
  })
  local out = {}
  for _, s in ipairs(data) do out[#out + 1] = m.status(s) end
  return { hashtag = tag, posts = out }
end
