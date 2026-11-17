-- List projects. Docs: https://learn.hex.tech/docs/api/api-reference (GET /projects)
-- HEX_API_TOKEN is attached by the host.
return function(input)
  local data = innbot.http.get_json("https://app.hex.tech/api/v1/projects", {
    credential = "HEX_API_TOKEN",
    query = { limit = math.max(1, math.min(tonumber(input.limit) or 25, 100)), sortBy = "LAST_EDITED_AT", includeArchived = "false" },
  })
  local out = {}
  for _, p in ipairs(data.values or {}) do
    out[#out + 1] = {
      id = p.id, title = p.title, description = p.description, type = p.type, status = (p.status or {}).name,
      owner = (p.owner or {}).email, last_edited_at = p.lastEditedAt, last_published_at = p.lastPublishedAt,
    }
  end
  return { projects = out }
end
