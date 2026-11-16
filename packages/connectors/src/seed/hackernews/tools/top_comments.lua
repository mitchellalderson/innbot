-- Top comments on one Hacker News story, through the Algolia HN API (no auth).
local function strip_html(s)
  if type(s) ~= "string" then return "" end
  s = s:gsub("<p>", "\n\n"):gsub("<[^>]+>", "")
  s = s:gsub("&#x27;", "'"):gsub("&#x2F;", "/"):gsub("&quot;", '"'):gsub("&gt;", ">"):gsub("&lt;", "<"):gsub("&amp;", "&")
  return s
end

return function(input)
  local id = tostring(input.story_id or "")
  if not id:match("^%d+$") then error("story_id must be a Hacker News item id") end
  local limit = math.max(1, math.min(tonumber(input.limit) or 10, 50))
  local data = innbot.http.get_json("https://hn.algolia.com/api/v1/search", {
    query = { tags = "comment,story_" .. id, hitsPerPage = limit },
  })
  local out = {}
  for _, hit in ipairs(data.hits or {}) do
    out[#out + 1] = {
      id = hit.objectID,
      author = hit.author,
      text = strip_html(hit.comment_text),
      created_at = hit.created_at,
      parent_id = hit.parent_id,
    }
  end
  local title = data.hits and data.hits[1] and data.hits[1].story_title or nil
  return { story_id = id, story_title = title, comments = out }
end
