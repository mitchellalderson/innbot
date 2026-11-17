-- Run a Composio tool that changes something (sends, creates, updates). Never one that deletes. Payment tools only run when read-only.
local c = require("lib.composio")

return function(input)
  return c.run(input.tool, input.arguments, { read = true, write = true })
end
