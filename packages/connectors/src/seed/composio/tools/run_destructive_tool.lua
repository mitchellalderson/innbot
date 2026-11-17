-- Run any Composio tool, including ones that delete. Payment tools only run when read-only.
local c = require("lib.composio")

return function(input)
  return c.run(input.tool, input.arguments, { read = true, write = true, destructive = true })
end
