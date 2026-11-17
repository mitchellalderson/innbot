-- Search Reddit posts through the OAuth API (app-only token attached by the host).
local reddit = require("lib.reddit")

local SORTS = { relevance = true, hot = true, top = true, new = true, comments = true }
local TIMES = { hour = true, day = true, week = true, month = true, year = true, all = true }

return function(input)
  local q = input.query
  if type(q) ~= "string" or q == "" then error("query is required") end
  local sort = SORTS[input.sort or ""] and input.sort or "relevance"
  local t = TIMES[input.time or ""] and input.time or "week"
  local limit = math.max(1, math.min(tonumber(input.limit) or 10, 50))
  local path = "/search"
  local query = { q = q, sort = sort, t = t, limit = limit }
  if input.subreddit then
    path = "/r/" .. reddit.check_name(input.subreddit) .. "/search"
    query.restrict_sr = 1
  end
  return { query = q, posts = reddit.listing(path, query) }
end
