-- Shared Mailchimp helper. Docs: https://mailchimp.com/developer/marketing/api-concepts/authentication/api-keys
local config = require("lib.config")
local M = {}

M.base = "https://" .. config.host .. "/3.0"

function M.get(path, query)
  return innbot.http.get_json(M.base .. path, { credential = "MAILCHIMP_API_KEY", query = query })
end

return M
