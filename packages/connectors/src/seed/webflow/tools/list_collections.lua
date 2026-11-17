-- Sites and their CMS collections. Docs: https://developers.webflow.com/data/v2.0.0/reference/sites/list, /cms/collections/list-collections
return function()
  local sites = innbot.http.get_json("https://api.webflow.com/v2/sites", { credential = "WEBFLOW_TOKEN" })
  local out = {}
  for _, s in ipairs(sites.sites or {}) do
    local cols = innbot.http.get_json("https://api.webflow.com/v2/sites/" .. s.id .. "/collections", { credential = "WEBFLOW_TOKEN" })
    local list = {}
    for _, c in ipairs(cols.collections or {}) do list[#list + 1] = { id = c.id, name = c.displayName, slug = c.slug } end
    out[#out + 1] = { site_id = s.id, site = s.displayName, last_published = s.lastPublished, collections = list }
  end
  return { sites = out }
end
