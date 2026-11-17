-- Recently updated discussions (GraphQL). Docs: https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions
local gh = require("lib.gh")

local QUERY = [[
query($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    discussions(first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { number title url createdAt updatedAt isAnswered upvoteCount author { login } category { name } comments { totalCount } }
    }
  }
}]]

return function(input)
  local owner, name = gh.repo(input.repo)
  local res = innbot.http.request({
    method = "POST",
    url = "https://api.github.com/graphql",
    credential = "GITHUB_TOKEN",
    headers = gh.headers,
    body = { query = QUERY, variables = { owner = owner, name = name, first = math.max(1, math.min(tonumber(input.limit) or 20, 50)) } },
  })
  local data = innbot.json.decode(res.body, true)
  if res.status >= 400 or data.errors then
    error("GitHub said: " .. tostring((data.errors and data.errors[1] and data.errors[1].message) or data.message or ("HTTP " .. res.status)))
  end
  local out = {}
  local repo = (data.data or {}).repository
  if not repo then error("Repo not found or the token cannot read it") end
  for _, d in ipairs(repo.discussions.nodes or {}) do
    out[#out + 1] = {
      number = d.number,
      title = d.title,
      category = (d.category or {}).name,
      author = (d.author or {}).login,
      answered = d.isAnswered,
      upvotes = d.upvoteCount,
      comments = (d.comments or {}).totalCount,
      updated_at = d.updatedAt,
      url = d.url,
    }
  end
  return { repo = owner .. "/" .. name, discussions = out }
end
