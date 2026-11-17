-- Insights for one Threads post. Docs: https://developers.facebook.com/docs/threads/insights
return function(input)
  local id = tostring(input.media_id or "")
  if not id:match("^%d+$") then error("media_id is required") end
  local data = innbot.http.get_json("https://graph.threads.com/v1.0/" .. id .. "/insights", {
    credential = "THREADS_ACCESS_TOKEN",
    query = { metric = "views,likes,replies,reposts,quotes,shares" },
  })
  local out = { media_id = id }
  for _, m in ipairs(data.data or {}) do out[m.name] = ((m.values or {})[1] or {}).value or (m.total_value or {}).value end
  return out
end
