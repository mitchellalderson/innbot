-- Composio REST API v3.1: one key reaches hundreds of apps; Composio holds each app's sign-in.
-- Docs: https://docs.composio.dev/reference/api-reference/tools.md, connected-accounts.md, auth-configs.md
local M = {}

local BASE = "https://backend.composio.dev/api/v3.1"

-- Each person brings their own Composio key (their own project), so one fixed user id per project.
M.USER = "innbot"

-- Toolkits that move money: only tools Composio marks read-only run (innbot never moves money).
local PAYMENTS = {
  stripe = true, paypal = true, square = true, braintree = true, adyen = true, razorpay = true,
  coinbase = true, plaid = true, wise = true, revolut = true, mercury = true, brex = true,
  ramp = true, venmo = true, cashapp = true, chargebee = true, lemon_squeezy = true, paddle = true,
}

function M.call(method, path, opts)
  opts = opts or {}
  local res = innbot.http.request({
    method = method,
    url = BASE .. path,
    credential = "COMPOSIO_API_KEY",
    query = opts.query,
    body = opts.body,
  })
  local ok, data = pcall(innbot.json.decode, res.body, true)
  if not ok then error("Composio sent a response that was not JSON (HTTP " .. res.status .. ")") end
  if res.status >= 400 then
    local e = (data or {}).error
    local msg = type(e) == "table" and (e.message or e.slug) or e
    local fix = type(e) == "table" and e.suggested_fix
    error("Composio said: " .. tostring(msg or ("HTTP " .. res.status)) .. (fix and (" " .. fix) or ""))
  end
  return data
end

function M.has_tag(tool, tag)
  for _, t in ipairs(tool.tags or {}) do
    if t == tag then return true end
  end
  return false
end

-- How innbot treats a Composio tool, from Composio's own hints. Unmarked tools count as writes.
function M.kind(tool)
  if M.has_tag(tool, "destructiveHint") then return "destructive" end
  if M.has_tag(tool, "readOnlyHint") then return "read" end
  return "write"
end

function M.toolkit_of(tool)
  return type(tool.toolkit) == "table" and tool.toolkit.slug or tostring(tool.toolkit or "")
end

function M.get_tool(slug)
  if type(slug) ~= "string" or not slug:match("^[%w_]+$") then error("tool must be a Composio tool slug like GMAIL_SEND_EMAIL") end
  return M.call("GET", "/tools/" .. slug)
end

-- Fetches the tool, checks what this innbot tool may run, then runs it for this project's user.
function M.run(slug, arguments, allowed)
  local tool = M.get_tool(slug)
  local kind = M.kind(tool)
  local toolkit = M.toolkit_of(tool)
  if PAYMENTS[toolkit] and kind ~= "read" then
    error(slug .. " is a " .. toolkit .. " tool that could move money. innbot only runs read-only payment tools.")
  end
  if not allowed[kind] then
    if kind == "destructive" then error(slug .. " can delete things. Use run_destructive_tool, which asks the user every time.") end
    error(slug .. " isn't marked read-only by Composio. Use run_tool, which asks the user first.")
  end
  if arguments ~= nil and type(arguments) ~= "table" then error("arguments must be an object") end
  local out = M.call("POST", "/tools/execute/" .. slug, {
    body = { user_id = M.USER, arguments = (arguments and next(arguments)) and arguments or innbot.json.object({}) },
  })
  if out.successful == false then
    local msg = tostring(out.error or "the tool failed")
    if msg:lower():find("connect") or msg:lower():find("no active") then
      msg = msg .. " Connect " .. toolkit .. " first with connect_app."
    end
    error("Composio: " .. msg)
  end
  return { tool = slug, toolkit = toolkit, data = M.clean(out.data), log_id = out.log_id }
end

-- ---------- Shaping results for the model ----------
-- Apps return what they store: an email body is often a full HTML page. The agent needs the text,
-- so HTML becomes plain text and every long string is capped. Keeps context small and cheap.

local MAX_TEXT = 4000

local ENTITIES = { nbsp = " ", amp = "&", lt = "<", gt = ">", quot = '"', apos = "'", mdash = "—", ndash = "–", hellip = "…", rsquo = "’", lsquo = "‘", rdquo = "”", ldquo = "“", zwnj = "", zwj = "" }

local function looks_like_html(s)
  return #s > 120 and (s:find("<!DOCTYPE", 1, true) or s:find("<html", 1, true) or s:find("<body", 1, true)
    or (s:find("</%a+>") and s:find("<%a[^>]*>")))
end

function M.html_to_text(s)
  s = s:gsub("<!%-%-.-%-%->", "")
  for _, tag in ipairs({ "style", "script", "head", "title" }) do
    local pat = "<" .. tag:gsub("%a", function(c) return "[" .. c:lower() .. c:upper() .. "]" end)
    local close = "</" .. tag:gsub("%a", function(c) return "[" .. c:lower() .. c:upper() .. "]" end) .. "%s*>"
    s = s:gsub(pat .. "[^>]*>.-" .. close, "")
  end
  -- Links keep their target, blocks become line breaks, every other tag goes.
  s = s:gsub('<[aA]%s[^>]-[hH][rR][eE][fF]%s*=%s*"([^"]*)"[^>]*>(.-)</[aA]%s*>', function(href, text)
    local t = text:gsub("<[^>]+>", ""):gsub("%s+", " ")
    if href:find("^https?://") and t ~= "" and not t:find(href, 1, true) then return t .. " (" .. href .. ")" end
    return t
  end)
  s = s:gsub("<[bB][rR]%s*/?>", "\n")
  s = s:gsub("</?[pP][^>]*>", "\n"):gsub("</?[dD][iI][vV][^>]*>", "\n"):gsub("</?[tT][rR][^>]*>", "\n")
  s = s:gsub("</?[hH]%d[^>]*>", "\n"):gsub("<[lL][iI][^>]*>", "\n- ")
  s = s:gsub("<[^>]+>", "")
  s = s:gsub("&#[xX](%x+);", function(h) local n = tonumber(h, 16); return n and n < 0x110000 and utf8.char(n) or "" end)
  s = s:gsub("&#(%d+);", function(d) local n = tonumber(d); return n and n < 0x110000 and utf8.char(n) or "" end)
  s = s:gsub("&(%a+);", function(name) return ENTITIES[name:lower()] or ("&" .. name .. ";") end)
  s = s:gsub("\r", ""):gsub("[ \t\194\160]+", " "):gsub(" *\n *", "\n"):gsub("\n\n\n+", "\n\n")
  return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function cap(s)
  if #s <= MAX_TEXT then return s end
  -- Cut on a character boundary (UTF-8 continuation bytes are 0x80–0xBF).
  local cut = MAX_TEXT
  while cut > 1 and s:byte(cut + 1) and s:byte(cut + 1) >= 0x80 and s:byte(cut + 1) < 0xC0 do cut = cut - 1 end
  return s:sub(1, cut) .. "… (" .. (#s - cut) .. " more characters)"
end

--- Walks a result: HTML strings become text, long strings are capped. Depth-limited.
function M.clean(v, depth)
  depth = depth or 0
  if type(v) == "string" then
    if looks_like_html(v) then v = M.html_to_text(v) end
    return cap(v)
  end
  if type(v) ~= "table" or depth > 12 or v == innbot.json.null then return v end
  local out = {}
  for k, x in pairs(v) do out[k] = M.clean(x, depth + 1) end
  return setmetatable(out, getmetatable(v))
end

return M
