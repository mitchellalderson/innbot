-- Create or update a person (by email) or company (by domain). A write, safe to repeat.
-- Docs: https://docs.attio.com/rest-api/endpoint-reference/people/upsert-a-person-record, companies/upsert-a-company-record
return function(input)
  local values, match
  if input.object == "people" then
    if type(input.email) ~= "string" or not input.email:find("@") then error("email is required for people") end
    match = "email_addresses"
    values = { email_addresses = { input.email } }
    if input.first_name or input.last_name then
      local first, last = input.first_name or "", input.last_name or ""
      values.name = { { first_name = first, last_name = last, full_name = (first .. " " .. last):gsub("^%s+", ""):gsub("%s+$", "") } }
    end
  elseif input.object == "companies" then
    if type(input.domain) ~= "string" or input.domain == "" then error("domain is required for companies") end
    match = "domains"
    values = { domains = { (input.domain:gsub("^https?://", ""):gsub("/.*$", "")) } }
    if type(input.name) == "string" and input.name ~= "" then values.name = input.name end
  else
    error("object must be people or companies")
  end
  local res = innbot.http.request({
    method = "PUT",
    url = "https://api.attio.com/v2/objects/" .. input.object .. "/records?matching_attribute=" .. match,
    credential = "ATTIO_API_KEY",
    body = { data = { values = values } },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 then error("Attio said: " .. tostring((data or {}).message or ("HTTP " .. res.status))) end
  local r = data.data or {}
  return { saved = true, object = input.object, record_id = (r.id or {}).record_id, url = r.web_url }
end
