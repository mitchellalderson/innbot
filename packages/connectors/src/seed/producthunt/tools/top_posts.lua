-- Top launches. Docs: https://api-v2-docs.producthunt.com/query/posts/
-- Without days it returns today's featured ranking; with days, launches since then by votes.
local QUERY = [[
query($first: Int!, $order: PostsOrder, $after: DateTime, $featured: Boolean, $topic: String) {
  posts(first: $first, order: $order, postedAfter: $after, featured: $featured, topic: $topic) {
    edges { node { id name slug tagline url website votesCount commentsCount createdAt dailyRank } }
  }
}]]

return function(input)
  local vars = { first = math.max(1, math.min(tonumber(input.limit) or 10, 20)), order = "RANKING", featured = true }
  if tonumber(input.days) then
    vars.order = "VOTES"
    vars.featured = nil
    vars.after = os.date("!%Y-%m-%dT00:00:00Z", os.time() - math.floor(tonumber(input.days)) * 86400)
  end
  if type(input.topic) == "string" and input.topic ~= "" then vars.topic = input.topic end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.producthunt.com/v2/api/graphql",
    credential = "PRODUCTHUNT_TOKEN",
    headers = { Accept = "application/json" },
    body = { query = QUERY, variables = vars },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 or data.errors then
    error("Product Hunt said: " .. tostring((data.errors and data.errors[1] and data.errors[1].message) or ("HTTP " .. res.status)))
  end
  local out = {}
  for _, e in ipairs(((data.data or {}).posts or {}).edges or {}) do
    local p = e.node
    out[#out + 1] = { name = p.name, slug = p.slug, tagline = p.tagline, votes = p.votesCount, comments = p.commentsCount, rank = p.dailyRank, created_at = p.createdAt, url = p.url, website = p.website }
  end
  return { posts = out }
end
