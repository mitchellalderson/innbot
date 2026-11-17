-- New Hacker News stories matching a query, newest first (Algolia HN API, no auth).
-- state.since is the newest story time seen; the host dedupes by story id.
return function(state, params)
  local query = params.query
  if type(query) ~= "string" or query == "" then error("query is required") end
  local q = { query = query, tags = "story", hitsPerPage = 30 }
  local since = tonumber(state.since)
  if since then q.numericFilters = "created_at_i>=" .. math.floor(since) end
  local data = innbot.http.get_json("https://hn.algolia.com/api/v1/search_by_date", { query = q })
  local events = {}
  local newest = since or 0
  for _, hit in ipairs(data.hits or {}) do
    local id = tostring(hit.objectID)
    events[#events + 1] = {
      id = id,
      title = hit.title or ("Story " .. id),
      data = {
        url = hit.url,
        points = hit.points,
        comments = hit.num_comments,
        author = hit.author,
        created_at = hit.created_at,
        hn_url = "https://news.ycombinator.com/item?id=" .. id,
      },
    }
    local t = tonumber(hit.created_at_i)
    if t and t > newest then newest = t end
  end
  return { events = events, state = { since = newest > 0 and newest or nil } }
end
