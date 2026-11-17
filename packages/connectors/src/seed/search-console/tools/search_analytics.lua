-- Search performance. Docs: https://developers.google.com/webmaster-tools/v1/searchanalytics/query
-- SEARCH_CONSOLE_ACCESS_TOKEN (a pasted OAuth token) is attached by the host. The site URL is percent-encoded in the path.
local DIMS = { query = true, page = true, country = true, device = true, date = true }

return function(input)
  local site = input.site_url
  if type(site) ~= "string" or not (site:match("^https?://") or site:match("^sc%-domain:")) then
    error("site_url must be like https://www.example.com/ or sc-domain:example.com")
  end
  local dims = {}
  for _, d in ipairs(input.dimensions or { "query" }) do if DIMS[d] then dims[#dims + 1] = d end end
  if #dims == 0 then dims = { "query" } end
  local now = os.time()
  local res = innbot.http.request({
    method = "POST",
    url = "https://www.googleapis.com/webmasters/v3/sites/" .. innbot.url_encode(site) .. "/searchAnalytics/query",
    credential = "SEARCH_CONSOLE_ACCESS_TOKEN",
    body = {
      startDate = input.start_date or os.date("!%Y-%m-%d", now - 28 * 86400),
      endDate = input.end_date or os.date("!%Y-%m-%d", now - 3 * 86400),
      dimensions = dims,
      rowLimit = math.max(1, math.min(tonumber(input.limit) or 25, 1000)),
    },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Search Console said: " .. tostring(((data or {}).error or {}).message or ("HTTP " .. res.status))) end
  local rows = {}
  for _, r in ipairs(data.rows or {}) do
    local row = { clicks = r.clicks, impressions = r.impressions, ctr = r.ctr, position = r.position }
    for i, d in ipairs(dims) do row[d] = (r.keys or {})[i] end
    rows[#rows + 1] = row
  end
  return { site_url = site, rows = rows }
end
