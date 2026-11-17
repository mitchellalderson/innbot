-- A GA4 report. Docs: https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport
-- GOOGLE_ANALYTICS_ACCESS_TOKEN (a pasted OAuth token) is attached by the host.
local function names(list, default)
  local out = {}
  for _, n in ipairs(list or default) do if type(n) == "string" and n:match("^[%w:_]+$") then out[#out + 1] = { name = n } end end
  return out
end

return function(input)
  local id = tostring(input.property_id or ""):gsub("^properties/", "")
  if not id:match("^%d+$") then error("property_id must be the numeric GA4 property id") end
  local metrics = names(input.metrics, { "activeUsers", "sessions" })
  local dims = names(input.dimensions, { "date" })
  local res = innbot.http.request({
    method = "POST",
    url = "https://analyticsdata.googleapis.com/v1beta/properties/" .. id .. ":runReport",
    credential = "GOOGLE_ANALYTICS_ACCESS_TOKEN",
    body = {
      dateRanges = { { startDate = input.start_date or "28daysAgo", endDate = input.end_date or "today" } },
      dimensions = dims,
      metrics = metrics,
      limit = math.max(1, math.min(tonumber(input.limit) or 100, 1000)),
    },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Google Analytics said: " .. tostring(((data or {}).error or {}).message or ("HTTP " .. res.status))) end
  local rows = {}
  for _, r in ipairs(data.rows or {}) do
    local row = {}
    for i, h in ipairs(data.dimensionHeaders or {}) do row[h.name] = (r.dimensionValues[i] or {}).value end
    for i, h in ipairs(data.metricHeaders or {}) do
      local v = (r.metricValues[i] or {}).value
      row[h.name] = tonumber(v) or v
    end
    rows[#rows + 1] = row
  end
  return { property_id = id, row_count = data.rowCount, rows = rows }
end
