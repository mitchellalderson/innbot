-- Recent messages in a channel. Docs: https://docs.discord.com/developers/resources/message#get-channel-messages
-- DISCORD_BOT_TOKEN is attached by the host as "Authorization: Bot …". Text needs the Message Content intent.
return function(input)
  local id = tostring(input.channel_id or "")
  if not id:match("^%d+$") then error("channel_id must be a numeric Discord channel id") end
  local data = innbot.http.get_json("https://discord.com/api/v10/channels/" .. id .. "/messages", {
    credential = "DISCORD_BOT_TOKEN",
    headers = { ["User-Agent"] = "DiscordBot (https://github.com/inngest, 1)" },
    query = { limit = math.max(1, math.min(tonumber(input.limit) or 50, 100)) },
  })
  local out = {}
  for _, m in ipairs(data) do
    out[#out + 1] = { id = m.id, author = (m.author or {}).username, text = m.content, time = m.timestamp, edited = m.edited_timestamp ~= nil or nil }
  end
  return { channel_id = id, messages = out }
end
