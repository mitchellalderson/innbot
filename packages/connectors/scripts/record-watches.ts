// Records the first poll of each seed watch and appends it to that package's fixtures (live network).
//   npx tsx scripts/record-watches.ts [name...]
import { readFileSync, writeFileSync } from "node:fs";
import { createHttpBridge, memoryRecorder, requestKey, seedPackages, wasmDriver } from "../src/index";

const only = new Set(process.argv.slice(2));
for (const pkg of seedPackages()) {
  const name = pkg.manifest.name;
  if (!pkg.watchExamples?.length || (only.size && !only.has(name))) continue;
  const rec = memoryRecorder("record", pkg.fixtures);
  const bridge = createHttpBridge({ manifest: pkg.manifest, getSecret: async () => null, recorder: rec });
  for (const ex of pkg.watchExamples) {
    const res = await wasmDriver.runWatch!({ manifest: pkg.manifest, files: pkg.files, watch: ex.watch, state: {}, params: ex.params }, bridge);
    console.log(name, ex.watch, res.ok ? `${res.events.length} events${res.replayed ? " (already recorded)" : ""}` : res.error);
  }
  const known = new Set(pkg.fixtures.map((f) => requestKey(f.request)));
  const added = rec.entries().filter((e) => !known.has(requestKey(e.request)));
  if (!added.length) continue;
  const url = new URL(`../src/seed/${name}/fixtures.json`, import.meta.url);
  const current = JSON.parse(readFileSync(url, "utf8"));
  for (const e of added) {
    let body = e.response.body;
    if (name === "hackernews") {
      const data = JSON.parse(body);
      for (const h of data.hits ?? []) delete h._highlightResult;
      body = JSON.stringify(data);
    }
    const ct = e.response.headers["content-type"];
    current.push({ request: e.request, response: { status: e.response.status, headers: ct ? { "content-type": ct } : {}, body, truncated: e.response.truncated } });
  }
  writeFileSync(url, JSON.stringify(current, null, 2) + "\n");
}
