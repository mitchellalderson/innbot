-- Post a message. A write. Docs: https://docs.discord.com/developers/resources/message#create-message
return function(input)
  local id = tostring(input.channel_id or "")
  if not id:match("^%d+$") then error("channel_id must be a numeric Discord channel id") end
  local text = input.text
  if type(text) ~= "string" or text == "" then error("text is required") end
  if utf8.len(text) and utf8.len(text) > 2000 then error("text is limited to 2000 characters") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://discord.com/api/v10/channels/" .. id .. "/messages",
    credential = "DISCORD_BOT_TOKEN",
    headers = { ["User-Agent"] = "DiscordBot (https://github.com/inngest, 1)" },
    body = { content = text, allowed_mentions = { parse = innbot.json.array({}) } },
  })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  data = ok and data or {}
  if res.status >= 400 then error("Discord said: " .. tostring(data.message or ("HTTP " .. res.status))) end
  return { posted = true, id = data.id, channel_id = id }
end
