-- Start connecting an app (Gmail, Slack, Notion …): returns a sign-in link for the user.
-- Uses Composio's managed sign-in for the app, creating it once in the user's Composio project.
local c = require("lib.composio")

return function(input)
  local toolkit = input.toolkit
  if type(toolkit) ~= "string" or not toolkit:match("^[%w_%-]+$") then error("toolkit is required, e.g. gmail") end
  toolkit = toolkit:lower()
  local configs = c.call("GET", "/auth_configs", { query = { toolkit_slug = toolkit, limit = 20 } })
  local config_id
  for _, a in ipairs(configs.items or {}) do
    if a.status == "ENABLED" and not config_id then config_id = a.id end
  end
  if not config_id then
    local made = c.call("POST", "/auth_configs", {
      body = { toolkit = { slug = toolkit }, auth_config = { type = "use_composio_managed_auth" } },
    })
    config_id = (made.auth_config or {}).id
    if not config_id then error("Composio didn't create a sign-in for " .. toolkit .. ".") end
  end
  local link = c.call("POST", "/connected_accounts/link", { body = { auth_config_id = config_id, user_id = c.USER } })
  -- `sign_in` becomes a card the user clicks (the host checks the link is on composio.dev).
  local label = (configs.items and configs.items[1] and configs.items[1].toolkit and configs.items[1].toolkit.name) or (toolkit:sub(1, 1):upper() .. toolkit:sub(2))
  return {
    toolkit = toolkit,
    sign_in = { url = link.redirect_url, label = label, expires_at = link.expires_at },
    note = "Once the user has signed in, list_connections shows " .. toolkit .. " as ACTIVE.",
  }
end
