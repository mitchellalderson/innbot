-- Find Composio tools by what they do. Returns each tool's slug, inputs and how innbot treats it.
local c = require("lib.composio")

return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required, e.g. 'send an email'") end
  local query = { query = q, limit = math.max(1, math.min(tonumber(input.limit) or 10, 25)) }
  if type(input.toolkit) == "string" and input.toolkit ~= "" then query.toolkit_slug = input.toolkit:lower() end
  local data = c.call("GET", "/tools", { query = query })
  local out = {}
  for _, t in ipairs(data.items or {}) do
    if not t.is_deprecated then
      local kind = c.kind(t)
      out[#out + 1] = {
        tool = t.slug,
        toolkit = c.toolkit_of(t),
        description = (t.description or ""):sub(1, 300),
        inputs = t.input_parameters,
        needs_connection = not t.no_auth,
        run_with = kind == "read" and "run_read_tool" or kind == "destructive" and "run_destructive_tool" or "run_tool",
      }
    end
  end
  return { tools = out, note = "Call the tool named in run_with. If it needs a connection that list_connections doesn't show, use connect_app first." }
end
