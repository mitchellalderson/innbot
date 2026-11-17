-- Search people and companies. Docs: https://docs.attio.com/rest-api/endpoint-reference/records/search-records
-- ATTIO_API_KEY is attached by the host. Search is eventually consistent.
return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local objects = {}
  for _, o in ipairs(input.objects or { "people", "companies" }) do
    if o == "people" or o == "companies" then objects[#objects + 1] = o end
  end
  if #objects == 0 then objects = { "people", "companies" } end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.attio.com/v2/objects/records/search",
    credential = "ATTIO_API_KEY",
    body = { query = q, objects = objects, limit = math.max(1, math.min(tonumber(input.limit) or 10, 25)), request_as = { type = "workspace" } },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Attio said: " .. tostring((data or {}).message or ("HTTP " .. res.status))) end
  local out = {}
  for _, r in ipairs(data.data or {}) do
    out[#out + 1] = {
      record_id = (r.id or {}).record_id,
      object = r.object_slug,
      name = r.record_text,
      emails = r.email_addresses,
      domains = r.domains,
    }
  end
  return { query = q, records = out }
end
