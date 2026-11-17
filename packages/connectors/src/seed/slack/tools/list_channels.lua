-- Channels in the workspace. Docs: https://docs.slack.dev/reference/methods/conversations.list
return function(input)
  local data = innbot.http.get_json("https://slack.com/api/conversations.list", {
    credential = "SLACK_BOT_TOKEN",
    query = { types = "public_channel,private_channel", exclude_archived = "true", limit = math.max(1, math.min(tonumber(input.limit) or 100, 200)) },
  })
  if not data.ok then error("Slack said: " .. tostring(data.error)) end
  local out = {}
  for _, c in ipairs(data.channels or {}) do
    out[#out + 1] = { id = c.id, name = c.name, private = c.is_private, members = c.num_members, bot_is_member = c.is_member }
  end
  return { channels = out }
end
