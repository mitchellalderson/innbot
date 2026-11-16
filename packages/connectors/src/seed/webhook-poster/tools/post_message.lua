-- Post a message to a Slack channel. A write: it asks for approval unless granted.
-- The bot token (SLACK_BOT_TOKEN) is attached by the host as a bearer token.
return function(input)
  local channel = input.channel
  local text = input.text
  if type(channel) ~= "string" or channel == "" then error("channel is required (an ID like C0123 or a name like #marketing)") end
  if type(text) ~= "string" or text == "" then error("text is required") end
  if #text > 3000 then error("text is limited to 3000 characters") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://slack.com/api/chat.postMessage",
    credential = "SLACK_BOT_TOKEN",
    headers = { ["Content-Type"] = "application/json; charset=utf-8" },
    body = { channel = channel, text = text, unfurl_links = false },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 or not data.ok then
    error("Slack said: " .. tostring(data.error or ("HTTP " .. res.status)))
  end
  return { posted = true, channel = data.channel, ts = data.ts }
end
