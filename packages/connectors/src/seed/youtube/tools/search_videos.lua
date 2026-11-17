-- Search videos. Docs: https://developers.google.com/youtube/v3/docs/search/list
-- YOUTUBE_API_KEY is attached by the host as the key query parameter.
return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local order = ({ relevance = true, date = true, viewCount = true })[input.order or ""] and input.order or "relevance"
  local params = { part = "snippet", type = "video", q = q, order = order, maxResults = math.max(1, math.min(tonumber(input.limit) or 10, 50)) }
  if tonumber(input.since_days) then
    params.publishedAfter = os.date("!%Y-%m-%dT%H:%M:%SZ", os.time() - math.floor(tonumber(input.since_days) * 86400))
  end
  local data = innbot.http.get_json("https://www.googleapis.com/youtube/v3/search", { credential = "YOUTUBE_API_KEY", query = params })
  local out = {}
  for _, item in ipairs(data.items or {}) do
    local s = item.snippet or {}
    local id = (item.id or {}).videoId
    out[#out + 1] = {
      id = id,
      title = s.title,
      description = s.description,
      channel = s.channelTitle,
      channel_id = s.channelId,
      published_at = s.publishedAt,
      url = id and ("https://www.youtube.com/watch?v=" .. id) or nil,
    }
  end
  return { query = q, videos = out }
end
