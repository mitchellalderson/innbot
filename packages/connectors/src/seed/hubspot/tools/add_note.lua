-- Add a note to a contact. A write. Docs: https://developers.hubspot.com/docs/api-reference/latest/crm/activities/notes/guide
-- Association type 202 is "note to contact".
return function(input)
  local id = tostring(input.contact_id or "")
  if not id:match("^%d+$") then error("contact_id must be the numeric HubSpot contact id") end
  if type(input.body) ~= "string" or input.body == "" then error("body is required") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.hubapi.com/crm/objects/2026-09/notes",
    credential = "HUBSPOT_ACCESS_TOKEN",
    body = {
      properties = { hs_timestamp = os.date("!%Y-%m-%dT%H:%M:%SZ"), hs_note_body = input.body },
      associations = { { to = { id = id }, types = { { associationCategory = "HUBSPOT_DEFINED", associationTypeId = 202 } } } },
    },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("HubSpot said: " .. tostring((data or {}).message or ("HTTP " .. res.status))) end
  return { added = true, note_id = data.id, contact_id = id }
end
