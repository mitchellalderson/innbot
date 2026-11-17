-- List records. Docs: https://airtable.com/developers/web/api/list-records
-- AIRTABLE_TOKEN is attached by the host.
return function(input)
  local base = tostring(input.base_id or "")
  if not base:match("^app[%w]+$") then error("base_id must look like appXXXXXXXXXXXXXX") end
  if type(input.table) ~= "string" or input.table == "" then error("table is required") end
  local params = { pageSize = math.max(1, math.min(tonumber(input.limit) or 20, 100)) }
  params.maxRecords = params.pageSize
  if type(input.filter_formula) == "string" and input.filter_formula ~= "" then params.filterByFormula = input.filter_formula end
  if type(input.view) == "string" and input.view ~= "" then params.view = input.view end
  local data = innbot.http.get_json("https://api.airtable.com/v0/" .. base .. "/" .. innbot.url_encode(input.table), {
    credential = "AIRTABLE_TOKEN", query = params,
  })
  local out = {}
  for _, r in ipairs(data.records or {}) do out[#out + 1] = { id = r.id, created_at = r.createdTime, fields = r.fields } end
  return { base_id = base, table = input.table, records = out, more = data.offset ~= nil }
end
