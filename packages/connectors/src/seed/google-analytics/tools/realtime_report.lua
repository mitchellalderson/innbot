-- Active users now. Docs: https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runRealtimeReport
return function(input)
  local id = tostring(input.property_id or ""):gsub("^properties/", "")
  if not id:match("^%d+$") then error("property_id must be the numeric GA4 property id") end
  local dim = type(input.dimension) == "string" and input.dimension:match("^[%w_]+$") and input.dimension or "country"
  local res = innbot.http.request({
    method = "POST",
    url = "https://analyticsdata.googleapis.com/v1beta/properties/" .. id .. ":runRealtimeReport",
    credential = "GOOGLE_ANALYTICS_ACCESS_TOKEN",
    body = { dimensions = { { name = dim } }, metrics = { { name = "activeUsers" } }, limit = math.max(1, math.min(tonumber(input.limit) or 10, 100)) },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Google Analytics said: " .. tostring(((data or {}).error or {}).message or ("HTTP " .. res.status))) end
  local rows, total = {}, 0
  for _, r in ipairs(data.rows or {}) do
    local n = tonumber((r.metricValues[1] or {}).value) or 0
    total = total + n
    rows[#rows + 1] = { [dim] = (r.dimensionValues[1] or {}).value, active_users = n }
  end
  return { property_id = id, active_users = total, rows = rows }
end
