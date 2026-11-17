-- Insights for one Instagram post. Docs: https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
-- impressions is deprecated for newer media; views replaces it.
return function(input)
  local id = tostring(input.media_id or "")
  if not id:match("^%d+$") then error("media_id is required") end
  local data = innbot.http.get_json("https://graph.facebook.com/v27.0/" .. id .. "/insights", {
    credential = "META_ACCESS_TOKEN",
    query = { metric = "views,reach,likes,comments,saved,shares,total_interactions" },
  })
  local out = { media_id = id }
  for _, m in ipairs(data.data or {}) do out[m.name] = ((m.values or {})[1] or {}).value end
  return out
end
