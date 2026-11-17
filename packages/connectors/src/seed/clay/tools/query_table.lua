-- Read rows from a Clay table (Enterprise). Docs: https://developers.clay.com/tables
-- CLAY_API_KEY is attached by the host as the clay-api-key header, and only to the public API host.
return function(input)
  local id = tostring(input.table_id or "")
  if not id:match("^t_[%w]+$") then error("table_id must look like t_…") end
  local select = {}
  for _, f in ipairs(input.fields or {}) do
    if type(f) == "string" and f ~= "" then select[#select + 1] = { field = f, as = (f:lower():gsub("[^%w]+", "_")) } end
  end
  if #select == 0 then error("fields is required: the field names to return") end
  local query = { tables = { { id = id } }, select = select, field_mode = "names" }
  if type(input.non_empty) == "string" and input.non_empty ~= "" then query.filter = { field = input.non_empty, op = "is_not_empty" } end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.clay.com/public/v0/tables/query",
    credential = "CLAY_API_KEY",
    body = { query = query, limit = math.max(1, math.min(tonumber(input.limit) or 20, 100)) },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Clay said: " .. tostring((data or {}).message or (data or {}).error or ("HTTP " .. res.status))) end
  local rows = {}
  for _, r in ipairs(data.data or {}) do
    local row = {}
    for _, s in ipairs(select) do
      local cell = r[s.as]
      row[s.field] = type(cell) == "table" and cell.value or cell
    end
    rows[#rows + 1] = row
  end
  return { table_id = id, rows = rows, more = data.cursor ~= nil }
end
