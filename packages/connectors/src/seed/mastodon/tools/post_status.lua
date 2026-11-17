-- Post a status. A write. Docs: https://docs.joinmastodon.org/methods/statuses/#create
-- The Idempotency-Key is derived from the text, so a retry within an hour does not post twice.
local m = require("lib.mastodon")

local function key(s)
  local h1, h2 = 5381, 52711
  for i = 1, #s do
    local c = s:byte(i)
    h1 = (h1 * 33 + c) % 4294967296
    h2 = (h2 * 31 + c) % 4294967296
  end
  return string.format("innbot-%08x%08x", h1, h2)
end

return function(input)
  local text = input.text
  if type(text) ~= "string" or text == "" then error("text is required") end
  local visibility = input.visibility or "public"
  local res = innbot.http.request({
    method = "POST",
    url = m.base .. "/api/v1/statuses",
    credential = "MASTODON_ACCESS_TOKEN",
    headers = { ["Idempotency-Key"] = key(visibility .. "\n" .. text) },
    body = { status = text, visibility = visibility },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Mastodon said: " .. tostring((data or {}).error or ("HTTP " .. res.status))) end
  return { posted = true, id = data.id, url = data.url }
end
