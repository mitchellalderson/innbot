-- Post to X. A write. Docs: https://docs.x.com/x-api/posts/create-post
-- Needs a user-context token (X_USER_TOKEN, pasted); the app bearer token cannot post.
return function(input)
  local text = input.text
  if type(text) ~= "string" or text == "" then error("text is required") end
  local body = { text = text }
  if type(input.reply_to) == "string" and input.reply_to:match("^%d+$") then
    body.reply = { in_reply_to_tweet_id = input.reply_to }
  end
  local res = innbot.http.request({ method = "POST", url = "https://api.x.com/2/tweets", credential = "X_USER_TOKEN", body = body })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  data = ok and data or {}
  if res.status >= 400 then error("X said: " .. tostring(data.detail or data.title or ("HTTP " .. res.status))) end
  local id = (data.data or {}).id
  return { posted = true, id = id, url = id and ("https://x.com/i/status/" .. id) or nil }
end
