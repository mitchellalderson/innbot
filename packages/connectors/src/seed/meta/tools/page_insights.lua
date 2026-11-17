-- Daily Page metrics. Docs: https://developers.facebook.com/docs/graph-api/reference/v27.0/insights
return function(input)
  local page = tostring(input.page_id or "")
  if not page:match("^[%w._-]+$") then error("page_id is required") end
  local metrics = {}
  for _, m in ipairs(input.metrics or {}) do if type(m) == "string" and m:match("^[%w_]+$") then metrics[#metrics + 1] = m end end
  if #metrics == 0 then metrics = { "page_post_engagements", "page_views_total", "page_follows" } end
  local days = math.max(1, math.min(tonumber(input.days) or 7, 90))
  local now = os.time()
  local data = innbot.http.get_json("https://graph.facebook.com/v27.0/" .. page .. "/insights", {
    credential = "META_ACCESS_TOKEN",
    query = { metric = table.concat(metrics, ","), period = "day", since = os.date("!%Y-%m-%d", now - days * 86400), ["until"] = os.date("!%Y-%m-%d", now) },
  })
  local out = {}
  for _, m in ipairs(data.data or {}) do
    local series = {}
    for _, v in ipairs(m.values or {}) do series[#series + 1] = { day = (v.end_time or ""):sub(1, 10), value = v.value } end
    out[#out + 1] = { metric = m.name, title = m.title, values = series }
  end
  return { page_id = page, days = days, metrics = out }
end
