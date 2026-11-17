-- Shared helpers: the instance base URL and turning statuses into plain text.
-- Docs: https://docs.joinmastodon.org/entities/Status/
local config = require("lib.config")
local M = {}

M.base = "https://" .. config.host

local ENTITIES = { amp = "&", lt = "<", gt = ">", quot = '"', apos = "'", nbsp = " " }

function M.text(html)
  if type(html) ~= "string" then return nil end
  local s = html:gsub("<br%s*/?>", "\n"):gsub("</p>%s*<p>", "\n\n"):gsub("<[^>]+>", "")
  s = s:gsub("&#(%d+);", function(n) return utf8.char(tonumber(n)) end)
  s = s:gsub("&(%a+);", function(e) return ENTITIES[e] or ("&" .. e .. ";") end)
  return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

function M.status(s)
  local a = s.account or {}
  return {
    id = s.id,
    text = M.text(s.content),
    author = a.acct,
    author_name = a.display_name,
    created_at = s.created_at,
    replies = s.replies_count,
    boosts = s.reblogs_count,
    favourites = s.favourites_count,
    url = s.url or s.uri,
  }
end

return M
