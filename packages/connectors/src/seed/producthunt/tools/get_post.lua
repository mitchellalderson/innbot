-- One launch. Docs: https://api-v2-docs.producthunt.com/query/post/
local QUERY = [[
query($slug: String!) {
  post(slug: $slug) { id name slug tagline description url website votesCount commentsCount reviewsCount reviewsRating dailyRank weeklyRank createdAt featuredAt }
}]]

return function(input)
  local slug = input.slug
  if type(slug) ~= "string" or not slug:match("^[%w-]+$") then error("slug is required, like inngest") end
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.producthunt.com/v2/api/graphql",
    credential = "PRODUCTHUNT_TOKEN",
    headers = { Accept = "application/json" },
    body = { query = QUERY, variables = { slug = slug } },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 or data.errors then
    error("Product Hunt said: " .. tostring((data.errors and data.errors[1] and data.errors[1].message) or ("HTTP " .. res.status)))
  end
  local p = (data.data or {}).post
  if not p then error("No launch with slug " .. slug) end
  return {
    name = p.name, tagline = p.tagline, description = p.description, votes = p.votesCount, comments = p.commentsCount,
    reviews = p.reviewsCount, rating = p.reviewsRating, daily_rank = p.dailyRank, weekly_rank = p.weeklyRank,
    created_at = p.createdAt, featured_at = p.featuredAt, url = p.url, website = p.website,
  }
end
