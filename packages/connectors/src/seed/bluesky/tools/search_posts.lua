-- Search Bluesky posts through the public AppView (no auth). Docs: https://docs.bsky.app/docs/api/app-bsky-feed-search-posts
-- public.api.bsky.app refuses search, so this uses api.bsky.app. Only the first page is open without a session.
return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local params = { q = q, limit = math.max(1, math.min(tonumber(input.limit) or 25, 100)), sort = input.sort == "top" and "top" or "latest" }
  if type(input.since) == "string" and input.since ~= "" then
    params.since = input.since:match("T") and input.since or (input.since .. "T00:00:00Z")
  end
  local data = innbot.http.get_json("https://api.bsky.app/xrpc/app.bsky.feed.searchPosts", { query = params })
  local out = {}
  for _, p in ipairs(data.posts or {}) do
    local a = p.author or {}
    local rkey = (p.uri or ""):match("/app%.bsky%.feed%.post/([^/]+)$")
    out[#out + 1] = {
      text = (p.record or {}).text,
      author = a.handle,
      author_name = a.displayName,
      created_at = (p.record or {}).createdAt,
      likes = p.likeCount,
      reposts = p.repostCount,
      replies = p.replyCount,
      url = (a.handle and rkey) and ("https://bsky.app/profile/" .. a.handle .. "/post/" .. rkey) or nil,
    }
  end
  return { query = q, total = data.hitsTotal, posts = out }
end
