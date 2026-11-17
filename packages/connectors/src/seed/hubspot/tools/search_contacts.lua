-- Search contacts. Docs: https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm
-- HUBSPOT_ACCESS_TOKEN is attached by the host. Search allows about 5 requests a second per account.
return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.hubapi.com/crm/objects/2026-09/contacts/search",
    credential = "HUBSPOT_ACCESS_TOKEN",
    body = {
      query = q,
      properties = { "email", "firstname", "lastname", "company", "jobtitle", "lifecyclestage" },
      limit = math.max(1, math.min(tonumber(input.limit) or 10, 100)),
    },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("HubSpot said: " .. tostring((data or {}).message or ("HTTP " .. res.status))) end
  local out = {}
  for _, r in ipairs(data.results or {}) do
    local p = r.properties or {}
    out[#out + 1] = {
      id = r.id, email = p.email, first_name = p.firstname, last_name = p.lastname, company = p.company,
      job_title = p.jobtitle, lifecycle_stage = p.lifecyclestage, created_at = r.createdAt, updated_at = r.updatedAt,
    }
  end
  return { query = q, total = data.total, contacts = out }
end
