-- Run a Composio tool that Composio marks read-only. Payment tools only run when read-only.
local c = require("lib.composio")

return function(input)
  return c.run(input.tool, input.arguments, { read = true })
end
