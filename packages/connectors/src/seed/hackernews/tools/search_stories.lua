-- Search Hacker News stories through the Algolia HN API (no auth).
return function(input)
  local query = input.query
  if type(query) ~= "string" or query == "" then error("query is required") end
  local limit = math.max(1, math.min(tonumber(input.limit) or 10, 50))
  local path = input.sort == "date" and "search_by_date" or "search"
  local params = { query = query, tags = "story", hitsPerPage = limit }
  if tonumber(input.since_days) then
    params.numericFilters = "created_at_i>" .. (os.time() - math.floor(tonumber(input.since_days) * 86400))
  end
  local data = innbot.http.get_json("https://hn.algolia.com/api/v1/" .. path, { query = params })
  local out = {}
  for _, hit in ipairs(data.hits or {}) do
    out[#out + 1] = {
      id = hit.objectID,
      title = hit.title,
      url = hit.url,
      points = hit.points,
      comments = hit.num_comments,
      author = hit.author,
      created_at = hit.created_at,
      hn_url = "https://news.ycombinator.com/item?id=" .. tostring(hit.objectID),
    }
  end
  return { query = query, total = data.nbHits, stories = out }
end
