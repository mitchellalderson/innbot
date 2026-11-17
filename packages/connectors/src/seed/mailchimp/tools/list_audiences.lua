-- Audiences and their stats. Docs: https://mailchimp.com/developer/marketing/api/lists/get-lists-info
local mc = require("lib.mc")

return function(input)
  local data = mc.get("/lists", { count = math.max(1, math.min(tonumber(input.limit) or 20, 100)), fields = "lists.id,lists.name,lists.stats,total_items" })
  local out = {}
  for _, l in ipairs(data.lists or {}) do
    local s = l.stats or {}
    out[#out + 1] = { id = l.id, name = l.name, members = s.member_count, unsubscribed = s.unsubscribe_count, open_rate_pct = s.open_rate, click_rate_pct = s.click_rate, last_sent = s.campaign_last_sent }
  end
  return { total = data.total_items, audiences = out }
end
