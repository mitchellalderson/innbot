-- Append paragraphs or bullets to a page. A write. Docs: https://developers.notion.com/reference/patch-block-children
local n = require("lib.notion")

return function(input)
  local id = n.id(input.page_id)
  if type(input.text) ~= "string" or input.text == "" then error("text is required") end
  local children = {}
  for line in (input.text .. "\n"):gmatch("(.-)\r?\n") do
    if line ~= "" then
      local bullet = line:match("^%- (.*)$")
      local kind = bullet and "bulleted_list_item" or "paragraph"
      local content = bullet or line
      -- Notion caps each text object at 2000 characters.
      local rich = {}
      for i = 1, #content, 2000 do rich[#rich + 1] = { type = "text", text = { content = content:sub(i, i + 1999) } } end
      children[#children + 1] = { object = "block", type = kind, [kind] = { rich_text = rich } }
    end
  end
  if #children > 100 then error("at most 100 lines per call") end
  local data = n.call("PATCH", "/blocks/" .. id .. "/children", { children = children })
  return { appended = #(data.results or {}), page_id = id }
end
