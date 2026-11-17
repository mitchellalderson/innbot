-- Items in a CMS collection (staged, so drafts are included). Docs: https://developers.webflow.com/data/v2.0.0/reference/cms/collection-items/staged-items/list-items
-- WEBFLOW_TOKEN is attached by the host.
return function(input)
  local id = tostring(input.collection_id or "")
  if not id:match("^%x+$") then error("collection_id is required") end
  local data = innbot.http.get_json("https://api.webflow.com/v2/collections/" .. id .. "/items", {
    credential = "WEBFLOW_TOKEN",
    query = { limit = math.max(1, math.min(tonumber(input.limit) or 20, 100)) },
  })
  local out = {}
  for _, it in ipairs(data.items or {}) do
    out[#out + 1] = {
      id = it.id, draft = it.isDraft, archived = it.isArchived, last_published = it.lastPublished,
      last_updated = it.lastUpdated, fields = it.fieldData,
    }
  end
  return { collection_id = id, total = (data.pagination or {}).total, items = out }
end
