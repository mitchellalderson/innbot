-- Post a message. A write. Docs: https://docs.slack.dev/reference/methods/chat.postMessage
return function(input)
  local channel, text = input.channel, input.text
  if type(channel) ~= "string" or channel == "" then error("channel is required") end
  if type(text) ~= "string" or text == "" then error("text is required") end
  local body = { channel = channel, text = text, unfurl_links = false }
  if type(input.thread_ts) == "string" and input.thread_ts ~= "" then body.thread_ts = input.thread_ts end
  local res = innbot.http.request({
    method = "POST",
    url = "https://slack.com/api/chat.postMessage",
    credential = "SLACK_BOT_TOKEN",
    headers = { ["Content-Type"] = "application/json; charset=utf-8" },
    body = body,
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 or not data.ok then error("Slack said: " .. tostring(data.error or ("HTTP " .. res.status))) end
  return { posted = true, channel = data.channel, ts = data.ts }
end
