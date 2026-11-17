-- Create records. A write. Docs: https://airtable.com/developers/web/api/create-records
return function(input)
  local base = tostring(input.base_id or "")
  if not base:match("^app[%w]+$") then error("base_id must look like appXXXXXXXXXXXXXX") end
  if type(input.table) ~= "string" or input.table == "" then error("table is required") end
  local records = {}
  for _, f in ipairs(input.records or {}) do
    if type(f) == "table" then records[#records + 1] = { fields = f } end
  end
  if #records == 0 then error("records is required: a list of field-name-to-value objects") end
  if #records > 10 then error("at most 10 records per call") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.airtable.com/v0/" .. base .. "/" .. innbot.url_encode(input.table),
    credential = "AIRTABLE_TOKEN",
    body = { records = records, typecast = true },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Airtable said: " .. tostring(((data or {}).error or {}).message or ("HTTP " .. res.status))) end
  local ids = {}
  for _, r in ipairs(data.records or {}) do ids[#ids + 1] = r.id end
  return { created = #ids, ids = ids }
end
