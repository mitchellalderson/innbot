-- Stars, forks and issues for a repo. Docs: https://docs.github.com/en/rest/repos/repos#get-a-repository
-- The stargazers list is limited to repo admins, so star history uses /stargazers/history (weekly counts).
local gh = require("lib.gh")

return function(input)
  local owner, name = gh.repo(input.repo)
  local r = gh.get("/repos/" .. owner .. "/" .. name)
  local out = {
    repo = r.full_name,
    description = r.description,
    stars = r.stargazers_count,
    forks = r.forks_count,
    watchers = r.subscribers_count,
    open_issues_and_prs = r.open_issues_count,
    pushed_at = r.pushed_at,
    url = r.html_url,
  }
  if input.star_history then
    local weeks = {}
    for _, w in ipairs(gh.get("/repos/" .. owner .. "/" .. name .. "/stargazers/history")) do
      weeks[#weeks + 1] = { week = os.date("!%Y-%m-%d", math.floor(w.week)), new_stars = w.total }
    end
    out.star_history = weeks
  end
  return out
end
