-- Recently sent campaigns. Docs: https://mailchimp.com/developer/marketing/api/campaigns/list-campaigns
local mc = require("lib.mc")

return function(input)
  local data = mc.get("/campaigns", { count = math.max(1, math.min(tonumber(input.limit) or 10, 100)), status = "sent", sort_field = "send_time", sort_dir = "DESC" })
  local out = {}
  for _, c in ipairs(data.campaigns or {}) do
    local st = c.settings or {}
    out[#out + 1] = { id = c.id, title = st.title, subject = st.subject_line, sent_at = c.send_time, emails_sent = c.emails_sent, audience_id = (c.recipients or {}).list_id, url = c.long_archive_url }
  end
  return { campaigns = out }
end
