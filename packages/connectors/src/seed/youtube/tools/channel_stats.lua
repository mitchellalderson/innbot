-- Channel statistics. Docs: https://developers.google.com/youtube/v3/docs/channels/list
return function(input)
  local params = { part = "snippet,statistics" }
  if type(input.channel_id) == "string" and input.channel_id ~= "" then
    params.id = input.channel_id
  elseif type(input.handle) == "string" and input.handle ~= "" then
    params.forHandle = input.handle:sub(1, 1) == "@" and input.handle or ("@" .. input.handle)
  else
    error("give a handle (like @inngest) or a channel_id")
  end
  local data = innbot.http.get_json("https://www.googleapis.com/youtube/v3/channels", { credential = "YOUTUBE_API_KEY", query = params })
  local c = (data.items or {})[1]
  if not c then error("No channel found") end
  local st, sn = c.statistics or {}, c.snippet or {}
  return {
    id = c.id,
    title = sn.title,
    handle = sn.customUrl,
    subscribers = (not st.hiddenSubscriberCount) and tonumber(st.subscriberCount) or nil,
    views = tonumber(st.viewCount),
    videos = tonumber(st.videoCount),
  }
end
