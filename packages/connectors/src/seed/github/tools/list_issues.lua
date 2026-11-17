-- Recently updated issues. Docs: https://docs.github.com/en/rest/issues/issues#list-repository-issues
-- This endpoint includes pull requests; they are left out.
local gh = require("lib.gh")

return function(input)
  local owner, name = gh.repo(input.repo)
  local state = ({ open = "open", closed = "closed", all = "all" })[input.state or "open"] or "open"
  local params = { state = state, sort = "updated", direction = "desc", per_page = math.max(1, math.min(tonumber(input.limit) or 20, 100)) }
  if tonumber(input.since_days) then params.since = os.date("!%Y-%m-%dT%H:%M:%SZ", os.time() - math.floor(tonumber(input.since_days) * 86400)) end
  local out = {}
  for _, i in ipairs(gh.get("/repos/" .. owner .. "/" .. name .. "/issues", params)) do
    if not i.pull_request then
      local labels = {}
      for _, l in ipairs(i.labels or {}) do labels[#labels + 1] = l.name end
      out[#out + 1] = {
        number = i.number,
        title = i.title,
        state = i.state,
        author = (i.user or {}).login,
        comments = i.comments,
        labels = labels,
        created_at = i.created_at,
        updated_at = i.updated_at,
        url = i.html_url,
      }
    end
  end
  return { repo = owner .. "/" .. name, issues = out }
end
