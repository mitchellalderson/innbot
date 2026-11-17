-- One campaign's report. Docs: https://mailchimp.com/developer/marketing/api/reports/get-campaign-report
-- Rates here are fractions (0.41 is 41%).
local mc = require("lib.mc")

return function(input)
  local id = tostring(input.campaign_id or "")
  if not id:match("^%w+$") then error("campaign_id is required") end
  local r = mc.get("/reports/" .. id)
  local o, c, b = r.opens or {}, r.clicks or {}, r.bounces or {}
  return {
    id = r.id, title = r.campaign_title, subject = r.subject_line, sent_at = r.send_time, emails_sent = r.emails_sent,
    unique_opens = o.unique_opens, open_rate = o.open_rate, unique_clicks = c.unique_clicks, click_rate = c.click_rate,
    unsubscribed = r.unsubscribed, hard_bounces = b.hard_bounces, soft_bounces = b.soft_bounces,
  }
end
