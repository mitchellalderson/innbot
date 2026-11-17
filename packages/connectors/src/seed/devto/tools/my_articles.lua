-- Your published articles with stats. Docs: https://developers.forem.com/api/v1#tag/users/operation/getUserPublishedArticles
-- DEVTO_API_KEY is attached by the host as the api-key header.
return function(input)
  local data = innbot.http.get_json("https://dev.to/api/articles/me/published", {
    credential = "DEVTO_API_KEY",
    headers = { Accept = "application/vnd.forem.api-v1+json" },
    query = { per_page = math.max(1, math.min(tonumber(input.limit) or 30, 100)) },
  })
  local out = {}
  for _, a in ipairs(data) do
    out[#out + 1] = { id = a.id, title = a.title, views = a.page_views_count, reactions = a.public_reactions_count, comments = a.comments_count, published_at = a.published_at, url = a.url }
  end
  return { articles = out }
end
