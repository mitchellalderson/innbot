-- Search pages shared with the integration. Docs: https://developers.notion.com/reference/post-search
local n = require("lib.notion")

return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local data = n.call("POST", "/search", {
    query = q,
    filter = { property = "object", value = "page" },
    sort = { direction = "descending", timestamp = "last_edited_time" },
    page_size = math.max(1, math.min(tonumber(input.limit) or 10, 100)),
  })
  local out = {}
  for _, p in ipairs(data.results or {}) do
    out[#out + 1] = { id = p.id, title = n.title(p), url = p.url, last_edited = p.last_edited_time }
  end
  return { query = q, pages = out }
end
