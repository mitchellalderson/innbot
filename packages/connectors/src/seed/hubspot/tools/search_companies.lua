-- Search companies. Docs: https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm
return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.hubapi.com/crm/objects/2026-09/companies/search",
    credential = "HUBSPOT_ACCESS_TOKEN",
    body = {
      query = q,
      properties = { "name", "domain", "industry", "numberofemployees", "lifecyclestage" },
      limit = math.max(1, math.min(tonumber(input.limit) or 10, 100)),
    },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("HubSpot said: " .. tostring((data or {}).message or ("HTTP " .. res.status))) end
  local out = {}
  for _, r in ipairs(data.results or {}) do
    local p = r.properties or {}
    out[#out + 1] = { id = r.id, name = p.name, domain = p.domain, industry = p.industry, employees = tonumber(p.numberofemployees), lifecycle_stage = p.lifecyclestage }
  end
  return { query = q, total = data.total, companies = out }
end
