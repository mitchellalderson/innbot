-- Create a draft CMS item. A write. Docs: https://developers.webflow.com/data/v2.0.0/reference/cms/collection-items/staged-items/create-item
-- Staged and a draft: nothing goes live until someone publishes it in Webflow.
return function(input)
  local id = tostring(input.collection_id or "")
  if not id:match("^%x+$") then error("collection_id is required") end
  local f = input.fields
  if type(f) ~= "table" or type(f.name) ~= "string" or type(f.slug) ~= "string" then error("fields must include name and slug") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.webflow.com/v2/collections/" .. id .. "/items",
    credential = "WEBFLOW_TOKEN",
    body = { isDraft = true, isArchived = false, fieldData = f },
  })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  data = ok and data or {}
  if res.status >= 400 then error("Webflow said: " .. tostring(data.message or ("HTTP " .. res.status))) end
  return { created = true, id = data.id, draft = true }
end
