-- Run a project's published version. A write. Docs: https://learn.hex.tech/docs/api/api-reference (POST /projects/{id}/runs)
return function(input)
  local id = tostring(input.project_id or "")
  if not id:match("^[%w-]+$") then error("project_id is required") end
  local body = { updatePublishedResults = input.update_published_results == true }
  if type(input.inputs) == "table" and next(input.inputs) ~= nil then body.inputs = input.inputs end
  local res = innbot.http.request({ method = "POST", url = "https://app.hex.tech/api/v1/projects/" .. id .. "/runs", credential = "HEX_API_TOKEN", body = body })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  data = ok and data or {}
  if res.status == 503 then error("Hex has no free kernel right now; try again shortly") end
  if res.status >= 400 then error("Hex said: " .. tostring(data.reason or data.message or ("HTTP " .. res.status))) end
  return { started = true, project_id = data.projectId, run_id = data.runId, run_url = data.runUrl, version = data.projectVersion }
end
