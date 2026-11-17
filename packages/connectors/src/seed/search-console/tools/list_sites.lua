-- Sites the token can see. Docs: https://developers.google.com/webmaster-tools/v1/sites/list
return function()
  local data = innbot.http.get_json("https://www.googleapis.com/webmasters/v3/sites", { credential = "SEARCH_CONSOLE_ACCESS_TOKEN" })
  local out = {}
  for _, s in ipairs(data.siteEntry or {}) do out[#out + 1] = { site_url = s.siteUrl, permission = s.permissionLevel } end
  return { sites = out }
end
