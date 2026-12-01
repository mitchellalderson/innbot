-- innbot.lua: the module connector tools use, and the runner that calls them.
--
-- Tools see:
--   innbot.http.request{ method, url, headers, body, query, credential, account } -> { status, headers, body, truncated }
--   innbot.http.get_json(url, opts) -> decoded body, response   (errors on status >= 400)
--   innbot.json.encode / innbot.json.decode / innbot.json.null
--   innbot.storage.get(key) / innbot.storage.set(key, value)
--   innbot.log(...)
--   innbot.url_encode(s), innbot.query_string(t)
--
-- Credentials are passed by name (`credential = "X_BEARER_TOKEN"`). The host attaches the value; the
-- tool never sees it. The HTTP transport is set by the driver: a JS function in WASM, or the
-- `innbot_http` sandbox tool (called with `inngest-tool`) in an Inngest Sandbox.

local json = require("json")

local innbot = { json = json, http = {}, storage = {} }

local MAX_LOGS = 200
local MAX_LOG_CHARS = 2000
local MAX_STORAGE_BYTES = 64 * 1024
local MAX_HTTP_CALLS = 50

local state = { transport = nil, logs = {}, storage = {}, http_calls = 0 }

-- ---------- logging ----------

function innbot.log(...)
  local n = select("#", ...)
  local parts = {}
  for i = 1, n do
    local v = select(i, ...)
    if type(v) == "table" then
      local ok, enc = pcall(json.encode, v)
      parts[i] = ok and enc or tostring(v)
    else
      parts[i] = tostring(v)
    end
  end
  local line = table.concat(parts, " ")
  if #line > MAX_LOG_CHARS then line = line:sub(1, MAX_LOG_CHARS) .. "…" end
  if #state.logs < MAX_LOGS then
    state.logs[#state.logs + 1] = line
  elseif #state.logs == MAX_LOGS then
    state.logs[#state.logs + 1] = "(more log lines dropped)"
  end
end

-- ---------- url helpers ----------

function innbot.url_encode(s)
  return (tostring(s):gsub("[^%w%-%._~]", function(c) return string.format("%%%02X", c:byte()) end))
end

function innbot.query_string(t)
  local keys = {}
  for k, v in pairs(t) do
    if v ~= nil and v ~= json.null then keys[#keys + 1] = tostring(k) end
  end
  table.sort(keys)
  local parts = {}
  for _, k in ipairs(keys) do
    parts[#parts + 1] = innbot.url_encode(k) .. "=" .. innbot.url_encode(tostring(t[k]))
  end
  return table.concat(parts, "&")
end

-- ---------- http ----------

function innbot.http.request(req)
  if type(req) ~= "table" then error("innbot.http.request takes a table", 2) end
  if type(req.url) ~= "string" then error("innbot.http.request needs a url", 2) end
  if not state.transport then error("innbot.http is not available here", 2) end
  state.http_calls = state.http_calls + 1
  if state.http_calls > MAX_HTTP_CALLS then error("Too many HTTP calls in one tool call (max " .. MAX_HTTP_CALLS .. ")", 2) end

  local url = req.url
  if type(req.query) == "table" then
    local qs = innbot.query_string(req.query)
    if qs ~= "" then url = url .. (url:find("?", 1, true) and "&" or "?") .. qs end
  end
  local headers = json.object({})
  if type(req.headers) == "table" then
    for k, v in pairs(req.headers) do headers[tostring(k)] = tostring(v) end
  end
  local body = req.body
  if type(body) == "table" then
    body = json.encode(body)
    local has_ct = false
    for k in pairs(headers) do if k:lower() == "content-type" then has_ct = true end end
    if not has_ct then headers["Content-Type"] = "application/json" end
  elseif body ~= nil and type(body) ~= "string" then
    body = tostring(body)
  end

  local payload = {
    method = string.upper(req.method or "GET"),
    url = url,
    headers = headers,
    body = body,
    credential = req.credential,
    account = req.account,
  }
  local raw = state.transport(json.encode(payload))
  if type(raw) ~= "string" or raw == "" then error("innbot.http: no response from the host", 2) end
  local ok, res = pcall(json.decode, raw, true)
  if not ok or type(res) ~= "table" then error("innbot.http: bad response from the host", 2) end
  if res.error then error(res.error, 2) end
  res.headers = res.headers or {}
  res.body = res.body or ""
  return res
end

function innbot.http.get_json(url, opts)
  local req = {}
  for k, v in pairs(opts or {}) do req[k] = v end
  req.url = url
  req.method = req.method or "GET"
  local headers = req.headers or {}
  headers["Accept"] = headers["Accept"] or "application/json"
  req.headers = headers
  local res = innbot.http.request(req)
  if res.status >= 400 then
    error(string.format("HTTP %d from %s: %s", res.status, url:match("^https?://([^/?#]+)") or url, res.body:sub(1, 300)), 2)
  end
  local ok, data = pcall(json.decode, res.body, true)
  if not ok then error("Response was not JSON" .. (res.truncated and " (it was cut off at the size limit)" or ""), 2) end
  return data, res
end

-- ---------- storage ----------

function innbot.storage.get(key)
  return state.storage[tostring(key)]
end

function innbot.storage.set(key, value)
  key = tostring(key)
  local prev = state.storage[key]
  state.storage[key] = value
  local ok, enc = pcall(json.encode, state.storage)
  if not ok then
    state.storage[key] = prev
    error("innbot.storage.set: value must be JSON (" .. tostring(enc) .. ")", 2)
  end
  if #enc > MAX_STORAGE_BYTES then
    state.storage[key] = prev
    error("innbot.storage.set: storage is limited to " .. (MAX_STORAGE_BYTES // 1024) .. " KB", 2)
  end
end

-- ---------- runner ----------

local function copy(t)
  local out = {}
  for k, v in pairs(t) do out[k] = v end
  return out
end

-- The public view tools get (no underscore internals).
local function public_innbot()
  return {
    json = json,
    http = { request = innbot.http.request, get_json = innbot.http.get_json },
    storage = { get = innbot.storage.get, set = innbot.storage.set },
    log = innbot.log,
    url_encode = innbot.url_encode,
    query_string = innbot.query_string,
  }
end

--- Builds the environment a tool runs in: no io, os (beyond time), debug, package, load or files.
local function tool_env(pub, read_lib, base)
  local env = {
    assert = assert, error = error, ipairs = ipairs, next = next, pairs = pairs, pcall = pcall,
    select = select, tonumber = tonumber, tostring = tostring, type = type, xpcall = xpcall,
    rawequal = rawequal, rawget = rawget, rawlen = rawlen, setmetatable = setmetatable, getmetatable = getmetatable,
    string = copy(string), table = copy(table), math = copy(math), utf8 = copy(utf8),
    coroutine = copy(coroutine),
    os = { time = base.os_time, clock = base.os_clock, date = base.os_date },
    innbot = pub, json = json,
    print = function(...) innbot.log(...) end,
    _VERSION = _VERSION,
  }
  env.string.dump = nil
  local loaded = {}
  env.require = function(name)
    if name == "innbot" then return pub end
    if name == "json" then return json end
    local lib = type(name) == "string" and name:match("^lib[./]([a-z][a-z0-9_]*)$")
    if not lib then error("require is limited to innbot, json and lib.<name>", 2) end
    if loaded[lib] ~= nil then return loaded[lib] end
    local src = read_lib(lib)
    if not src then error("No module lib/" .. lib .. ".lua", 2) end
    local chunk, err = base.load(src, "=lib/" .. lib .. ".lua", "t", env)
    if not chunk then error(err, 0) end
    local v = chunk()
    if v == nil then v = true end
    loaded[lib] = v
    return v
  end
  env._G = env
  return env
end

-- Captured before drivers strip globals.
local base = {
  load = load, os_time = os and os.time, os_clock = os and os.clock, os_date = os and os.date,
  traceback = debug and debug.traceback, sethook = debug and debug.sethook,
}

--- Runs one tool. Returns the result envelope (a table).
--- opts: { tool, source, input, storage, transport, read_lib(name) -> src|nil, watch = true for a watch,
---         check = function() errors when over time (called from an instruction hook) }
function innbot._run(opts)
  state.transport = opts.transport
  state.logs = {}
  state.storage = type(opts.storage) == "table" and opts.storage or {}
  state.http_calls = 0

  local function envelope(ok, output, err)
    if next(state.storage) == nil then state.storage = json.object({}) end
    return { ok = ok, output = output, error = err, logs = json.array(state.logs), storage = state.storage, httpCalls = state.http_calls }
  end

  -- Tools: tools/<name>.lua returns function(input). Watches: watches/<name>.lua returns
  -- function(state, params) and answers { events = {...}, state = newState }.
  local path = (opts.watch and "watches/" or "tools/") .. opts.tool .. ".lua"
  local env = tool_env(public_innbot(), opts.read_lib or function() return nil end, base)
  local chunk, err = base.load(opts.source, "=" .. path, "t", env)
  if not chunk then return envelope(false, nil, "Syntax error: " .. tostring(err)) end

  if opts.check and base.sethook then
    base.sethook(function() opts.check() end, "", 10000)
  end

  local ok, fn = pcall(chunk)
  if not ok then
    if base.sethook then base.sethook() end
    return envelope(false, nil, tostring(fn))
  end
  if type(fn) ~= "function" then
    if base.sethook then base.sethook() end
    return envelope(false, nil, path .. (opts.watch and " must return function(state, params) ... end" or " must return function(input) ... end"))
  end

  local input = opts.input
  if input == nil or input == json.null then input = {} end
  local handler = function(e) return tostring(e) end
  local ok2, out
  if opts.watch then
    local st = type(input) == "table" and input.state or nil
    if type(st) ~= "table" then st = {} end
    local params = type(input) == "table" and input.params or nil
    if type(params) ~= "table" then params = {} end
    ok2, out = xpcall(fn, handler, st, params)
  else
    ok2, out = xpcall(fn, handler, input)
  end
  if base.sethook then base.sethook() end
  if not ok2 then return envelope(false, nil, out) end
  if opts.watch and type(out) ~= "table" then
    return envelope(false, nil, path .. " must return { events = {...}, state = {...} }")
  end

  local enc_ok, enc_err = pcall(json.encode, out)
  if not enc_ok then return envelope(false, nil, (opts.watch and "Watch" or "Tool") .. " output is not JSON: " .. tostring(enc_err)) end
  if out == nil then out = json.null end
  return envelope(true, out, nil)
end

return innbot
