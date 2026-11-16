-- A small RSS 2.0 / Atom parser. Pattern-based, enough for well-formed feeds.
local M = {}

local ENTITIES = { amp = "&", lt = "<", gt = ">", quot = '"', apos = "'", nbsp = " " }

local function utf8char(n)
  local ok, c = pcall(utf8.char, n)
  return ok and c or ""
end

function M.decode_entities(s)
  return (s:gsub("&(#?x?)(%w+);", function(kind, v)
    if kind == "#" then return utf8char(tonumber(v) or 0) end
    if kind == "#x" then return utf8char(tonumber(v, 16) or 0) end
    return ENTITIES[v] or ("&" .. kind .. v .. ";")
  end))
end

local function text_of(s)
  if not s then return nil end
  local cdata = s:match("^%s*<!%[CDATA%[(.-)%]%]>%s*$")
  if cdata then s = cdata else s = M.decode_entities(s) end
  s = s:gsub("<[^>]+>", " "):gsub("%s+", " ")
  s = s:gsub("^%s+", ""):gsub("%s+$", "")
  return s
end

local function tag(block, name)
  local inner = block:match("<" .. name .. "[^>]*>(.-)</" .. name .. ">")
  return text_of(inner)
end

local function atom_link(block)
  local alt = block:match('<link[^>]-rel="alternate"[^>]-href="([^"]+)"') or block:match('<link[^>]-href="([^"]+)"[^>]-rel="alternate"')
  return alt or block:match('<link[^>]-href="([^"]+)"')
end

function M.parse(xml, limit)
  local items = {}
  local title
  if xml:find("<feed", 1, true) and not xml:find("<rss", 1, true) then
    title = tag(xml:match("^(.-)<entry") or xml, "title")
    for block in xml:gmatch("<entry[^>]*>(.-)</entry>") do
      items[#items + 1] = {
        title = tag(block, "title"),
        link = atom_link(block),
        published = tag(block, "published") or tag(block, "updated"),
        summary = tag(block, "summary") or tag(block, "content"),
        id = tag(block, "id"),
      }
      if #items >= limit then break end
    end
  else
    title = tag(xml:match("^(.-)<item") or xml, "title")
    for block in xml:gmatch("<item[^>]*>(.-)</item>") do
      items[#items + 1] = {
        title = tag(block, "title"),
        link = tag(block, "link"),
        published = tag(block, "pubDate") or tag(block, "dc:date"),
        summary = tag(block, "description"),
        id = tag(block, "guid"),
        comments = tag(block, "comments"),
      }
      if #items >= limit then break end
    end
  end
  for _, it in ipairs(items) do
    if it.summary and #it.summary > 600 then it.summary = it.summary:sub(1, 600) .. "…" end
  end
  return { title = title, items = items }
end

return M
