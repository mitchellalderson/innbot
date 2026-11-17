-- A page's title and top-level text. Docs: https://developers.notion.com/reference/retrieve-a-page, /get-block-children
local n = require("lib.notion")

local PREFIX = { heading_1 = "# ", heading_2 = "## ", heading_3 = "### ", bulleted_list_item = "- ", numbered_list_item = "1. ", to_do = "- [ ] ", quote = "> " }

return function(input)
  local id = n.id(input.page_id)
  local page = n.call("GET", "/pages/" .. id)
  local blocks = n.call("GET", "/blocks/" .. id .. "/children?page_size=100")
  local lines = {}
  for _, b in ipairs(blocks.results or {}) do
    local body = b[b.type]
    if type(body) == "table" and body.rich_text then
      local prefix = PREFIX[b.type] or ""
      if b.type == "to_do" and body.checked then prefix = "- [x] " end
      lines[#lines + 1] = prefix .. n.plain(body.rich_text)
    elseif b.type == "child_page" then
      lines[#lines + 1] = "[page] " .. tostring((body or {}).title)
    end
  end
  return { id = page.id, title = n.title(page), url = page.url, text = table.concat(lines, "\n"), more = blocks.has_more or nil }
end
