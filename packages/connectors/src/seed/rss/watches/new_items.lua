-- New items in an RSS or Atom feed on one of this connector's hosts. Items are keyed by guid, then
-- link, then title; the host remembers which it has seen.
local feed = require("lib.feed")

return function(state, params)
  local url = params.url
  if type(url) ~= "string" or not url:match("^https://") then error("url must be an https feed URL") end
  local res = innbot.http.request({
    url = url,
    headers = { Accept = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8" },
  })
  if res.status >= 400 then error("HTTP " .. res.status .. " from the feed") end
  local parsed = feed.parse(res.body, 50)
  local events = {}
  for _, it in ipairs(parsed.items) do
    local id = it.id or it.link or it.title
    if id then
      events[#events + 1] = {
        id = id,
        title = it.title or id,
        data = { link = it.link, published = it.published, summary = it.summary, comments = it.comments, feed = parsed.title },
      }
    end
  end
  return { events = events, state = {} }
end
