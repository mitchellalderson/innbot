-- Apps connected to Composio for this project, so you know what can run before you run it.
local c = require("lib.composio")

return function(input)
  local query = { user_ids = c.USER, limit = 100 }
  if type(input.toolkit) == "string" and input.toolkit ~= "" then query.toolkit_slugs = input.toolkit:lower() end
  local data = c.call("GET", "/connected_accounts", { query = query })
  local out = {}
  for _, a in ipairs(data.items or {}) do
    out[#out + 1] = { toolkit = (a.toolkit or {}).slug, status = a.status, id = a.id, created = a.created_at }
  end
  return { connections = out }
end
