-- Articles by tag or author. Docs: https://developers.forem.com/api/v1#tag/articles/operation/getArticles
-- Public: no key needed. The v1 Accept header is required, or dev.to serves the beta API.
return function(input)
  local params = { per_page = math.max(1, math.min(tonumber(input.limit) or 10, 100)) }
  if type(input.tag) == "string" and input.tag ~= "" then params.tag = input.tag:gsub("^#", "") end
  if type(input.username) == "string" and input.username ~= "" then params.username = input.username:gsub("^@", "") end
  if tonumber(input.top_days) then params.top = math.floor(tonumber(input.top_days)) end
  if not params.tag and not params.username then error("give a tag or a username") end
  local data = innbot.http.get_json("https://dev.to/api/articles", { headers = { Accept = "application/vnd.forem.api-v1+json" }, query = params })
  local out = {}
  for _, a in ipairs(data) do
    out[#out + 1] = {
      id = a.id, title = a.title, description = a.description, author = (a.user or {}).username, tags = a.tag_list,
      reactions = a.public_reactions_count, comments = a.comments_count, published_at = a.published_timestamp, url = a.url,
    }
  end
  return { articles = out }
end
