-- Top posts in a subreddit for a time window, through the OAuth API (app-only token attached by the host).
local reddit = require("lib.reddit")

local TIMES = { hour = true, day = true, week = true, month = true, year = true, all = true }

return function(input)
  local sub = reddit.check_name(input.subreddit)
  local t = TIMES[input.time or ""] and input.time or "day"
  local limit = math.max(1, math.min(tonumber(input.limit) or 10, 50))
  local posts = reddit.listing("/r/" .. sub .. "/top", { t = t, limit = limit })
  return { subreddit = sub, time = t, posts = posts }
end
