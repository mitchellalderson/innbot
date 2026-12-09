-- run.lua: command-line runner used inside an Inngest Sandbox.
--   lua5.4 run.lua <tool> <input-json-file> [<storage-json-file>]
--   lua5.4 run.lua --watch <watch> <input-json-file> [<storage-json-file>]   (input: { state, params })
-- Run from the package directory (tools/ and lib/ beside it). Prints one marker line, then one line
-- of JSON: the result envelope { ok, output, error, logs, storage, httpCalls }.
-- HTTP goes through the host: the `innbot-http` shim, or as a fallback `inngest-tool --stdin
-- innbot_http` (the driver sets INNBOT_HTTP_CMD). Request JSON on stdin, response JSON on stdout.
-- The host bridge checks hosts and attaches credentials outside the sandbox.

local MARKER = "@@INNBOT_RESULT@@"
local script_dir = (arg and arg[0] or ""):match("^(.*)/[^/]*$") or "."
package.path = script_dir .. "/?.lua;" .. package.path

local json = require("json")
local innbot = require("innbot")

local function emit(env)
  io.stdout:write("\n", MARKER, "\n", json.encode(env), "\n")
  io.stdout:flush()
end

local function read_file(path)
  local f = io.open(path, "rb")
  if not f then return nil end
  local s = f:read("a")
  f:close()
  return s
end

local function shell_quote(s)
  return "'" .. tostring(s):gsub("'", "'\\''") .. "'"
end

local function tool_transport(request_json)
  local path = os.tmpname()
  local f = assert(io.open(path, "wb"))
  f:write(request_json)
  f:close()
  local errpath = path .. ".err"
  -- The driver names the command: the `innbot-http` shim, or `inngest-tool --stdin innbot_http`.
  local cmd = os.getenv("INNBOT_HTTP_CMD") or "innbot-http"
  local p = io.popen(cmd .. " < " .. shell_quote(path) .. " 2> " .. shell_quote(errpath), "r")
  if not p then
    os.remove(path)
    return json.encode({ error = "innbot.http: " .. cmd .. " is not available" })
  end
  local out = p:read("a")
  local _, _, code = p:close()
  os.remove(path)
  local ef = io.open(errpath, "rb")
  local err = ef and ef:read("a") or ""
  if ef then ef:close() end
  os.remove(errpath)
  if out == nil or out == "" then
    -- The call failed before the host answered: say how, instead of an empty reply.
    err = err:gsub("%s+$", ""):sub(-400)
    local why = err ~= "" and err or (cmd .. " exited " .. tostring(code or "?") .. " with no output")
    return json.encode({ error = "innbot.http: the host didn't answer (" .. why .. ")", code = "sandbox_tool" })
  end
  return out
end

local watch = arg[1] == "--watch"
local tool, input_path, storage_path
if watch then
  tool, input_path, storage_path = arg[2], arg[3], arg[4]
else
  tool, input_path, storage_path = arg[1], arg[2], arg[3]
end
if not tool or not tool:match("^[a-z][a-z0-9_]*$") or not input_path then
  emit({ ok = false, error = "usage: lua5.4 run.lua <tool> <input-json-file> [<storage-json-file>]", logs = {}, storage = json.object({}), httpCalls = 0 })
  os.exit(2)
end

local dir = watch and "watches/" or "tools/"
local source = read_file(dir .. tool .. ".lua")
if not source then
  emit({ ok = false, error = "No file " .. dir .. tool .. ".lua", logs = {}, storage = json.object({}), httpCalls = 0 })
  os.exit(1)
end

local input_text = read_file(input_path) or "{}"
local ok_in, input = pcall(json.decode, input_text, true)
if not ok_in then
  emit({ ok = false, error = "Input is not JSON: " .. tostring(input), logs = {}, storage = json.object({}), httpCalls = 0 })
  os.exit(1)
end

local storage = {}
if storage_path then
  local text = read_file(storage_path)
  if text and text ~= "" then
    local ok_s, s = pcall(json.decode, text, true)
    if ok_s and type(s) == "table" then storage = s end
  end
end

local deadline = tonumber(os.getenv("INNBOT_DEADLINE_SECONDS") or "")
local started = os.clock()

local env = innbot._run({
  tool = tool,
  watch = watch,
  source = source,
  input = input,
  storage = storage,
  transport = tool_transport,
  read_lib = function(name) return read_file("lib/" .. name .. ".lua") end,
  check = deadline and function()
    if os.clock() - started > deadline then error("Tool ran out of time", 0) end
  end or nil,
})
emit(env)
