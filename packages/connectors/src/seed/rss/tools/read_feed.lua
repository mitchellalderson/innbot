-- Read an RSS or Atom feed. The URL must be on one of this connector's declared hosts; the host
-- refuses anything else, including redirects elsewhere.
local feed = require("lib.feed")

return function(input)
  local url = input.url
  if type(url) ~= "string" or not url:match("^https://") then error("url must be an https feed URL") end
  local limit = math.max(1, math.min(tonumber(input.limit) or 10, 50))
  local res = innbot.http.request({
    url = url,
    headers = { Accept = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8" },
  })
  if res.status >= 400 then error("HTTP " .. res.status .. " from the feed") end
  local parsed = feed.parse(res.body, limit)
  parsed.url = url
  parsed.truncated = res.truncated or nil
  return parsed
end
