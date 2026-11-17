-- An organisation's recent posts. Docs: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
-- LINKEDIN_ACCESS_TOKEN (a pasted member token) is attached by the host.
return function(input)
  local org = tostring(input.organization_id or ""):gsub("^urn:li:organization:", "")
  if not org:match("^%d+$") then error("organization_id must be the numeric organisation id") end
  local limit = math.max(1, math.min(tonumber(input.limit) or 10, 100))
  local data = innbot.http.get_json("https://api.linkedin.com/rest/posts", {
    credential = "LINKEDIN_ACCESS_TOKEN",
    headers = { ["LinkedIn-Version"] = "202610", ["X-Restli-Protocol-Version"] = "2.0.0", ["X-RestLi-Method"] = "FINDER" },
    query = { q = "author", author = "urn:li:organization:" .. org, count = limit, sortBy = "LAST_MODIFIED" },
  })
  local out = {}
  for _, p in ipairs(data.elements or {}) do
    out[#out + 1] = {
      id = p.id,
      text = p.commentary,
      state = p.lifecycleState,
      visibility = p.visibility,
      published_at = p.publishedAt and os.date("!%Y-%m-%dT%H:%M:%SZ", p.publishedAt // 1000) or nil,
      url = p.id and ("https://www.linkedin.com/feed/update/" .. p.id) or nil,
    }
  end
  return { organization_id = org, posts = out }
end
