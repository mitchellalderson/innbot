-- Organic share statistics. Docs: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics
return function(input)
  local org = tostring(input.organization_id or ""):gsub("^urn:li:organization:", "")
  if not org:match("^%d+$") then error("organization_id must be the numeric organisation id") end
  local url = "https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity="
    .. innbot.url_encode("urn:li:organization:" .. org)
  local days = tonumber(input.days)
  if days then
    -- Rest.li 2.0 structure syntax: the parentheses and colons stay literal.
    local stop = (os.time() // 86400) * 86400
    local start = stop - math.floor(math.max(1, math.min(days, 365))) * 86400
    url = url .. string.format("&timeIntervals=(timeRange:(start:%d,end:%d),timeGranularityType:DAY)", start * 1000, stop * 1000)
  end
  local data = innbot.http.get_json(url, {
    credential = "LINKEDIN_ACCESS_TOKEN",
    headers = { ["LinkedIn-Version"] = "202610", ["X-Restli-Protocol-Version"] = "2.0.0" },
  })
  local out = {}
  for _, e in ipairs(data.elements or {}) do
    local s = e.totalShareStatistics or {}
    local range = (e.timeRange or {})
    out[#out + 1] = {
      day = range.start and os.date("!%Y-%m-%d", range.start // 1000) or nil,
      impressions = s.impressionCount,
      unique_impressions = s.uniqueImpressionsCount,
      clicks = s.clickCount,
      likes = s.likeCount,
      comments = s.commentCount,
      shares = s.shareCount,
      engagement = s.engagement,
    }
  end
  return { organization_id = org, period = days and ("last " .. math.floor(days) .. " days") or "lifetime", stats = out }
end
