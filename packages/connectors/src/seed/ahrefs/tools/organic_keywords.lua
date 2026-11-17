-- Top organic keywords. Docs: https://docs.ahrefs.com/api/docs (site-explorer/organic-keywords)
return function(input)
  local domain = tostring(input.domain or ""):gsub("^https?://", ""):gsub("/.*$", "")
  if not domain:match("^[%w.-]+%.[%a]+$") then error("domain is required, like inngest.com") end
  local date = type(input.date) == "string" and input.date:match("^%d%d%d%d%-%d%d%-%d%d$") and input.date or os.date("!%Y-%m-%d")
  local country = type(input.country) == "string" and input.country:match("^%a%a$") and input.country:lower() or "us"
  local data = innbot.http.get_json("https://api.ahrefs.com/v3/site-explorer/organic-keywords", {
    credential = "AHREFS_API_KEY",
    query = {
      target = domain, date = date, country = country, mode = "domain",
      select = "keyword,volume,best_position,best_position_url,sum_traffic",
      order_by = "sum_traffic:desc", limit = math.max(1, math.min(tonumber(input.limit) or 20, 100)),
    },
  })
  local out = {}
  for _, k in ipairs(data.keywords or {}) do
    out[#out + 1] = { keyword = k.keyword, volume = k.volume, position = k.best_position, url = k.best_position_url, traffic = k.sum_traffic }
  end
  return { domain = domain, country = country, keywords = out }
end
