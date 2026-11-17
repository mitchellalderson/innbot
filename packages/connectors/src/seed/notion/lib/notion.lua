-- Shared Notion helpers. Docs: https://developers.notion.com/reference/versioning
local M = {}

M.headers = { ["Notion-Version"] = "2026-03-11" }

function M.id(s)
  s = tostring(s or ""):gsub("%-", ""):match("(%x+)$") or ""
  if #s ~= 32 then error("page_id must be a Notion page id or URL") end
  return s
end

function M.call(method, path, body)
  local res = innbot.http.request({ method = method, url = "https://api.notion.com/v1" .. path, credential = "NOTION_TOKEN", headers = M.headers, body = body })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  data = ok and data or {}
  if res.status >= 400 then error("Notion said: " .. tostring(data.message or ("HTTP " .. res.status))) end
  return data
end

function M.plain(rich)
  local parts = {}
  for _, t in ipairs(rich or {}) do parts[#parts + 1] = t.plain_text or "" end
  return table.concat(parts)
end

function M.title(page)
  for _, prop in pairs(page.properties or {}) do
    if type(prop) == "table" and prop.type == "title" then return M.plain(prop.title) end
  end
  return nil
end

return M
