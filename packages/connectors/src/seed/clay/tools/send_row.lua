-- Add a row to a Clay table through its webhook source. A write.
-- Docs: https://www.university.clay.com/docs/webhook-integration-docs
-- CLAY_WEBHOOK_TOKEN is attached by the host as x-clay-webhook-auth, and only to the webhook host.
return function(input)
  local id = tostring(input.webhook_id or ""):gsub("^https://api%.clay%.com/v3/sources/webhook/", "")
  if not id:match("^[%w_-]+$") then error("webhook_id must be the last part of the webhook URL") end
  if type(input.row) ~= "table" or next(input.row) == nil then error("row is required: column name to value") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.clay.com/v3/sources/webhook/" .. id,
    credential = "CLAY_WEBHOOK_TOKEN",
    body = input.row,
  })
  if res.status >= 400 then error("Clay said: HTTP " .. res.status .. " " .. res.body:sub(1, 200)) end
  return { sent = true }
end
