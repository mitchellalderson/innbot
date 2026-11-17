-- Recent Instagram business media. Docs: https://developers.facebook.com/docs/instagram-platform/reference/ig-user/media
return function(input)
  local user = tostring(input.ig_user_id or "")
  if not user:match("^%d+$") then error("ig_user_id must be the numeric Instagram business account id") end
  local data = innbot.http.get_json("https://graph.facebook.com/v27.0/" .. user .. "/media", {
    credential = "META_ACCESS_TOKEN",
    query = { fields = "id,caption,media_type,permalink,timestamp,like_count,comments_count", limit = math.max(1, math.min(tonumber(input.limit) or 10, 100)) },
  })
  local out = {}
  for _, p in ipairs(data.data or {}) do
    out[#out + 1] = { id = p.id, caption = p.caption, type = p.media_type, created_at = p.timestamp, likes = p.like_count, comments = p.comments_count, url = p.permalink }
  end
  return { ig_user_id = user, media = out }
end
