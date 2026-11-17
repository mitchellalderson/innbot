-- A Facebook Page's recent posts. Docs: https://developers.facebook.com/docs/graph-api/reference/page/feed
-- META_ACCESS_TOKEN is attached by the host as the access_token query parameter.
return function(input)
  local page = tostring(input.page_id or "")
  if not page:match("^[%w._-]+$") then error("page_id is required") end
  local data = innbot.http.get_json("https://graph.facebook.com/v27.0/" .. page .. "/feed", {
    credential = "META_ACCESS_TOKEN",
    query = { fields = "id,message,created_time,permalink_url,shares", limit = math.max(1, math.min(tonumber(input.limit) or 10, 100)) },
  })
  local out = {}
  for _, p in ipairs(data.data or {}) do
    out[#out + 1] = { id = p.id, text = p.message, created_at = p.created_time, shares = (p.shares or {}).count, url = p.permalink_url }
  end
  return { page_id = page, posts = out }
end
