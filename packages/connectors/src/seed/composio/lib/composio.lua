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
  return { tool = slug, toolkit = toolkit, data = out.data, log_id = out.log_id }
end

return M
