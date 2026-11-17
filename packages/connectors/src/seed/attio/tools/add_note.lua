-- Add a note to a record. A write. Docs: https://docs.attio.com/rest-api/endpoint-reference/notes/create-a-note
return function(input)
  if input.object ~= "people" and input.object ~= "companies" then error("object must be people or companies") end
  for _, k in ipairs({ "record_id", "title", "content" }) do
    if type(input[k]) ~= "string" or input[k] == "" then error(k .. " is required") end
  end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.attio.com/v2/notes",
    credential = "ATTIO_API_KEY",
    body = { data = { parent_object = input.object, parent_record_id = input.record_id, title = input.title, format = "markdown", content = input.content } },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Attio said: " .. tostring((data or {}).message or ("HTTP " .. res.status))) end
  return { added = true, note_id = ((data.data or {}).id or {}).note_id }
end
