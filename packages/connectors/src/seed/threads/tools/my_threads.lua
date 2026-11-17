-- Your recent Threads posts. Docs: https://developers.facebook.com/docs/threads/retrieve-and-discover-posts/retrieve-posts
-- THREADS_ACCESS_TOKEN is attached by the host as the access_token query parameter.
return function(input)
  local data = innbot.http.get_json("https://graph.threads.com/v1.0/me/threads", {
    credential = "THREADS_ACCESS_TOKEN",
    query = { fields = "id,text,permalink,timestamp,media_type,is_quote_post", limit = math.max(1, math.min(tonumber(input.limit) or 10, 100)) },
  })
  local out = {}
  for _, p in ipairs(data.data or {}) do
    out[#out + 1] = { id = p.id, text = p.text, type = p.media_type, quote = p.is_quote_post, created_at = p.timestamp, url = p.permalink }
  end
  return { posts = out }
end
