-- Domain rating and backlink counts. Docs: https://docs.ahrefs.com/api/docs (site-explorer/domain-rating, /backlinks-stats)
-- AHREFS_API_KEY is attached by the host. Two calls, each at least 50 API units.
return function(input)
  local domain = tostring(input.domain or ""):gsub("^https?://", ""):gsub("/.*$", "")
  if not domain:match("^[%w.-]+%.[%a]+$") then error("domain is required, like inngest.com") end
  local date = type(input.date) == "string" and input.date:match("^%d%d%d%d%-%d%d%-%d%d$") and input.date or os.date("!%Y-%m-%d")
  local dr = innbot.http.get_json("https://api.ahrefs.com/v3/site-explorer/domain-rating", {
    credential = "AHREFS_API_KEY", query = { target = domain, date = date },
  })
  local bl = innbot.http.get_json("https://api.ahrefs.com/v3/site-explorer/backlinks-stats", {
    credential = "AHREFS_API_KEY", query = { target = domain, date = date, mode = "domain" },
  })
  local r, m = dr.domain_rating or {}, bl.metrics or {}
  return {
    domain = domain, date = date, domain_rating = r.domain_rating, ahrefs_rank = r.ahrefs_rank,
    live_backlinks = m.live, all_time_backlinks = m.all_time, live_referring_domains = m.live_refdomains,
  }
end
