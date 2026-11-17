-- Shared GitHub helpers. Docs: https://docs.github.com/en/rest/about-the-rest-api/api-versions
local M = {}

M.headers = { Accept = "application/vnd.github+json", ["X-GitHub-Api-Version"] = "2022-11-28" }

function M.repo(s)
  if type(s) ~= "string" then error("repo is required, like inngest/inngest") end
  local owner, name = s:gsub("^https://github%.com/", ""):match("^([%w_.-]+)/([%w_.-]+)$")
  if not owner then error("repo must be owner/name, like inngest/inngest") end
  return owner, name
end

function M.get(path, query)
  return innbot.http.get_json("https://api.github.com" .. path, { credential = "GITHUB_TOKEN", headers = M.headers, query = query })
end

return M
