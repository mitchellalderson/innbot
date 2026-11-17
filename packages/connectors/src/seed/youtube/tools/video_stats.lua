-- Video statistics. Docs: https://developers.google.com/youtube/v3/docs/videos/list
return function(input)
  local ids = {}
  for _, id in ipairs(input.video_ids or {}) do
    if type(id) == "string" and id:match("^[%w_-]+$") then ids[#ids + 1] = id end
  end
  if #ids == 0 then error("video_ids is required") end
  if #ids > 50 then error("at most 50 video_ids") end
  local data = innbot.http.get_json("https://www.googleapis.com/youtube/v3/videos", {
    credential = "YOUTUBE_API_KEY",
    query = { part = "snippet,statistics", id = table.concat(ids, ",") },
  })
  local out = {}
  for _, v in ipairs(data.items or {}) do
    local st, sn = v.statistics or {}, v.snippet or {}
    out[#out + 1] = {
      id = v.id,
      title = sn.title,
      published_at = sn.publishedAt,
      views = tonumber(st.viewCount),
      likes = tonumber(st.likeCount),
      comments = tonumber(st.commentCount),
    }
  end
  return { videos = out }
end
