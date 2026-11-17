-- Shared helpers for the reddit connector.
local M = {}

-- Reddit asks for a unique, descriptive User-Agent: <platform>:<app id>:<version> (by <owner>).
M.USER_AGENT = "server:innbot.reddit-connector:v1.1 (agent research; by innbot)"
M.API = "https://oauth.reddit.com"
-- Declared credential: the host fetches an app-only OAuth token and attaches it. Tools never see it.
M.CREDENTIAL = "REDDIT_APP"

function M.check_name(name)
  name = tostring(name or ""):gsub("^/?r/", "")
  if not name:match("^[%w_]+$") or #name > 21 then error("subreddit must be a name like marketing") end
  return name
end

function M.listing(path, query)
  query.raw_json = 1
  local data = innbot.http.get_json(M.API .. path, {
    query = query,
    credential = M.CREDENTIAL,
    headers = { ["User-Agent"] = M.USER_AGENT },
  })
  local out = {}
  for _, child in ipairs((data.data or {}).children or {}) do
    local p = child.data or {}
    local text = p.selftext or ""
    if #text > 500 then text = text:sub(1, 500) .. "…" end
    out[#out + 1] = {
      id = p.id,
      title = p.title,
      subreddit = p.subreddit,
      author = p.author,
      score = p.score,
      comments = p.num_comments,
      url = p.url,
      permalink = p.permalink and ("https://www.reddit.com" .. p.permalink) or nil,
      created_utc = p.created_utc,
      text = text,
    }
  end
  return out
end

return M
