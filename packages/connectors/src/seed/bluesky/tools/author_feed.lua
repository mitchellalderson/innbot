-- One account's recent posts, no replies. Docs: https://docs.bsky.app/docs/api/app-bsky-feed-get-author-feed
return function(input)
  local actor = tostring(input.handle or ""):gsub("^@", "")
  if actor == "" then error("handle is required") end
  local data = innbot.http.get_json("https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed", {
    query = { actor = actor, limit = math.max(1, math.min(tonumber(input.limit) or 20, 100)), filter = "posts_no_replies" },
  })
  local out = {}
  for _, item in ipairs(data.feed or {}) do
    local p = item.post or {}
    local a = p.author or {}
    local rkey = (p.uri or ""):match("/app%.bsky%.feed%.post/([^/]+)$")
    out[#out + 1] = {
      text = (p.record or {}).text,
      author = a.handle,
      repost = item.reason ~= nil or nil,
      created_at = (p.record or {}).createdAt,
      likes = p.likeCount,
      reposts = p.repostCount,
      replies = p.replyCount,
      url = (a.handle and rkey) and ("https://bsky.app/profile/" .. a.handle .. "/post/" .. rkey) or nil,
    }
  end
  return { handle = actor, posts = out }
end
