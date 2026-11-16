-- json.lua: a small pure-Lua JSON encoder/decoder for innbot connectors (Lua 5.4).
-- json.null is the JSON null sentinel. Tables with consecutive integer keys from 1 encode as arrays;
-- an empty table encodes as [] unless marked with json.object({}).

local json = {}

json.null = setmetatable({}, { __tostring = function() return "null" end, __name = "json.null" })
local object_mt = { __name = "json.object" }
local array_mt = { __name = "json.array" }

function json.object(t) return setmetatable(t or {}, object_mt) end
function json.array(t) return setmetatable(t or {}, array_mt) end

-- ---------- encode ----------

local escapes = {
  ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f',
  ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t',
}

local function escape_str(s)
  return '"' .. s:gsub('[%c"\\]', function(c)
    return escapes[c] or string.format("\\u%04x", c:byte())
  end) .. '"'
end

local function is_array(t)
  local mt = getmetatable(t)
  if mt == object_mt then return false end
  if mt == array_mt then return true end
  local n = 0
  for k in pairs(t) do
    if math.type(k) ~= "integer" or k < 1 then return false end
    n = n + 1
  end
  for i = 1, n do
    if t[i] == nil then return false end
  end
  return true
end

local encode_value

local function encode_table(t, stack, depth)
  if stack[t] then error("json.encode: circular reference", 0) end
  if depth > 200 then error("json.encode: nested too deeply", 0) end
  stack[t] = true
  local out = {}
  if is_array(t) then
    for i = 1, #t do out[i] = encode_value(t[i], stack, depth + 1) end
    stack[t] = nil
    return "[" .. table.concat(out, ",") .. "]"
  end
  local keys = {}
  for k in pairs(t) do
    local tk = type(k)
    if tk ~= "string" and tk ~= "number" then error("json.encode: object keys must be strings", 0) end
    keys[#keys + 1] = k
  end
  table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
  for i, k in ipairs(keys) do
    out[i] = escape_str(tostring(k)) .. ":" .. encode_value(t[k], stack, depth + 1)
  end
  stack[t] = nil
  return "{" .. table.concat(out, ",") .. "}"
end

encode_value = function(v, stack, depth)
  local tv = type(v)
  if v == nil or v == json.null then return "null"
  elseif tv == "boolean" then return v and "true" or "false"
  elseif tv == "number" then
    if v ~= v or v == math.huge or v == -math.huge then error("json.encode: cannot encode NaN or infinity", 0) end
    if math.type(v) == "integer" then return string.format("%d", v) end
    if v == math.floor(v) and math.abs(v) < 2^53 then return string.format("%d", math.floor(v)) end
    return string.format("%.14g", v)
  elseif tv == "string" then return escape_str(v)
  elseif tv == "table" then return encode_table(v, stack, depth)
  end
  error("json.encode: cannot encode a " .. tv, 0)
end

function json.encode(v)
  return encode_value(v, {}, 0)
end

-- ---------- decode ----------

local function decode_error(str, i, msg)
  local line, col = 1, 1
  for j = 1, i - 1 do
    if str:sub(j, j) == "\n" then line = line + 1; col = 1 else col = col + 1 end
  end
  error(string.format("json.decode: %s at line %d column %d", msg, line, col), 0)
end

local function skip_ws(str, i)
  local _, e = str:find("^[ \n\r\t]*", i)
  return e + 1
end

local function codepoint_to_utf8(n)
  if n < 0x80 then return string.char(n)
  elseif n < 0x800 then return string.char(0xC0 | (n >> 6), 0x80 | (n & 0x3F))
  elseif n < 0x10000 then return string.char(0xE0 | (n >> 12), 0x80 | ((n >> 6) & 0x3F), 0x80 | (n & 0x3F))
  else return string.char(0xF0 | (n >> 18), 0x80 | ((n >> 12) & 0x3F), 0x80 | ((n >> 6) & 0x3F), 0x80 | (n & 0x3F)) end
end

local unescapes = { ['"'] = '"', ['\\'] = '\\', ['/'] = '/', b = '\b', f = '\f', n = '\n', r = '\r', t = '\t' }

local decode_value

local function decode_string(str, i)
  -- i points at the opening quote
  local parts = {}
  local j = i + 1
  while true do
    local s, e = str:find('["\\]', j)
    if not s then decode_error(str, i, "unterminated string") end
    if s > j then
      local chunk = str:sub(j, s - 1)
      if chunk:find("[\0-\31]") then decode_error(str, j, "control character in string") end
      parts[#parts + 1] = chunk
    end
    local c = str:sub(s, s)
    if c == '"' then return table.concat(parts), s + 1 end
    local esc = str:sub(s + 1, s + 1)
    if esc == "u" then
      local hex = str:sub(s + 2, s + 5)
      if not hex:match("^%x%x%x%x$") then decode_error(str, s, "bad unicode escape") end
      local n = tonumber(hex, 16)
      local nxt = s + 6
      if n >= 0xD800 and n <= 0xDBFF then
        local lo = str:match("^\\u(%x%x%x%x)", nxt)
        if lo then
          local m = tonumber(lo, 16)
          if m >= 0xDC00 and m <= 0xDFFF then
            n = 0x10000 + ((n - 0xD800) << 10) + (m - 0xDC00)
            nxt = nxt + 6
          end
        end
      end
      parts[#parts + 1] = codepoint_to_utf8(n)
      j = nxt
    else
      local r = unescapes[esc]
      if not r then decode_error(str, s, "bad escape") end
      parts[#parts + 1] = r
      j = s + 2
    end
  end
end

local function decode_number(str, i)
  local s, e = str:find("^-?%d+%.?%d*[eE]?[-+]?%d*", i)
  if not s then decode_error(str, i, "bad number") end
  local text = str:sub(s, e)
  local n = math.tointeger(tonumber(text)) or tonumber(text)
  if n == nil then decode_error(str, i, "bad number") end
  return n, e + 1
end

local function decode_array(str, i, depth)
  local arr = {}
  local n = 0
  i = skip_ws(str, i + 1)
  if str:sub(i, i) == "]" then return arr, i + 1 end
  while true do
    local v
    v, i = decode_value(str, i, depth + 1)
    n = n + 1
    arr[n] = v
    i = skip_ws(str, i)
    local c = str:sub(i, i)
    if c == "]" then return arr, i + 1 end
    if c ~= "," then decode_error(str, i, "expected ',' or ']'") end
    i = skip_ws(str, i + 1)
  end
end

local function decode_object(str, i, depth)
  local obj = {}
  i = skip_ws(str, i + 1)
  if str:sub(i, i) == "}" then return obj, i + 1 end
  while true do
    if str:sub(i, i) ~= '"' then decode_error(str, i, "expected string key") end
    local k
    k, i = decode_string(str, i)
    i = skip_ws(str, i)
    if str:sub(i, i) ~= ":" then decode_error(str, i, "expected ':'") end
    i = skip_ws(str, i + 1)
    local v
    v, i = decode_value(str, i, depth + 1)
    obj[k] = v
    i = skip_ws(str, i)
    local c = str:sub(i, i)
    if c == "}" then return obj, i + 1 end
    if c ~= "," then decode_error(str, i, "expected ',' or '}'") end
    i = skip_ws(str, i + 1)
  end
end

decode_value = function(str, i, depth)
  if depth > 200 then decode_error(str, i, "nested too deeply") end
  i = skip_ws(str, i)
  local c = str:sub(i, i)
  if c == "{" then return decode_object(str, i, depth)
  elseif c == "[" then return decode_array(str, i, depth)
  elseif c == '"' then return decode_string(str, i)
  elseif c == "-" or c:match("%d") then return decode_number(str, i)
  elseif str:sub(i, i + 3) == "true" then return true, i + 4
  elseif str:sub(i, i + 4) == "false" then return false, i + 5
  elseif str:sub(i, i + 3) == "null" then return json.null, i + 4
  end
  decode_error(str, i, c == "" and "unexpected end of input" or ("unexpected character '" .. c .. "'"))
end

--- Decodes JSON text. JSON null becomes json.null (pass nulls_as_nil = true to drop them from objects).
function json.decode(str, nulls_as_nil)
  if type(str) ~= "string" then error("json.decode: expected a string, got " .. type(str), 0) end
  local v, i = decode_value(str, 1, 0)
  i = skip_ws(str, i)
  if i <= #str then decode_error(str, i, "trailing characters") end
  if nulls_as_nil then
    local function strip(x)
      if type(x) ~= "table" then return x end
      for k, val in pairs(x) do
        if val == json.null then x[k] = nil else strip(val) end
      end
      return x
    end
    if v == json.null then return nil end
    return strip(v)
  end
  return v
end

return json
