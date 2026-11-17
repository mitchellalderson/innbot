-- Recent messages in a channel. Docs: https://docs.slack.dev/reference/methods/conversations.history
-- SLACK_BOT_TOKEN is attached by the host. Slack reports errors as 200 with ok=false.
return function(input)
  local channel = input.channel
  if type(channel) ~= "string" or not channel:match("^[CGD][%w]+$") then error("channel must be a channel ID like C0123ABC") end
  local params = { channel = channel, limit = math.max(1, math.min(tonumber(input.limit) or 30, 200)) }
  if tonumber(input.since_hours) then params.oldest = tostring(os.time() - math.floor(tonumber(input.since_hours) * 3600)) end
  local data = innbot.http.get_json("https://slack.com/api/conversations.history", { credential = "SLACK_BOT_TOKEN", query = params })
  if not data.ok then error("Slack said: " .. tostring(data.error)) end
  local out = {}
  for _, m in ipairs(data.messages or {}) do
    out[#out + 1] = {
      ts = m.ts,
      time = m.ts and os.date("!%Y-%m-%dT%H:%M:%SZ", math.floor(tonumber(m.ts))) or nil,
      user = m.user or m.bot_id,
      text = m.text,
      replies = m.reply_count,
      thread_ts = m.thread_ts,
    }
  end
  return { channel = channel, has_more = data.has_more, messages = out }
end
