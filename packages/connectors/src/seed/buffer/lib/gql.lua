-- Buffer's API is GraphQL at the root path. Errors come back as 200 with errors[].
-- Docs: https://developers.buffer.com/guides/getting-started.md
local M = {}

function M.call(query, variables)
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.buffer.com",
    credential = "BUFFER_API_KEY",
    body = { query = query, variables = variables or innbot.json.object({}) },
  })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  if not ok then error("Buffer sent a response that was not JSON (HTTP " .. res.status .. ")") end
  if res.status >= 400 or data.errors then
    error("Buffer said: " .. tostring((data.errors and data.errors[1] and data.errors[1].message) or ("HTTP " .. res.status)))
  end
  return data.data or {}
end

function M.organizations()
  local d = M.call("query { account { organizations { id name } } }")
  return ((d.account or {}).organizations) or {}
end

return M
