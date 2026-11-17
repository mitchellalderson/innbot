-- A run's status. Docs: https://learn.hex.tech/docs/api/api-reference (GET /projects/{id}/runs/{runId})
return function(input)
  local pid, rid = tostring(input.project_id or ""), tostring(input.run_id or "")
  if not pid:match("^[%w-]+$") or not rid:match("^[%w-]+$") then error("project_id and run_id are required") end
  local r = innbot.http.get_json("https://app.hex.tech/api/v1/projects/" .. pid .. "/runs/" .. rid, { credential = "HEX_API_TOKEN" })
  return {
    status = r.status, started_at = r.startTime, ended_at = r.endTime,
    seconds = r.elapsedTime and math.floor(r.elapsedTime / 1000) or nil, run_url = r.runUrl, trigger = r.runTrigger,
  }
end
