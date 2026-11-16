-- Search posts from the last 7 days on X (API v2 recent search). Needs X_BEARER_TOKEN, attached by the host.
return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local limit = math.max(10, math.min(tonumber(input.limit) or 10, 100))
  local data = innbot.http.get_json("https://api.x.com/2/tweets/search/recent", {
    credential = "X_BEARER_TOKEN",
    query = {
      query = q,
      max_results = limit,
      ["tweet.fields"] = "created_at,public_metrics,author_id,lang",
      expansions = "author_id",
      ["user.fields"] = "username,name",
    },
  })
  local users = {}
  for _, u in ipairs((data.includes or {}).users or {}) do users[u.id] = u end
  local out = {}
  for _, t in ipairs(data.data or {}) do
    local u = users[t.author_id] or {}
    local m = t.public_metrics or {}
    out[#out + 1] = {
      id = t.id,
      text = t.text,
      created_at = t.created_at,
      author = u.username,
      author_name = u.name,
      likes = m.like_count,
      reposts = m.retweet_count,
      replies = m.reply_count,
      url = u.username and ("https://x.com/" .. u.username .. "/status/" .. t.id) or nil,
    }
  end
  return { query = q, count = (data.meta or {}).result_count or #out, posts = out }
end
