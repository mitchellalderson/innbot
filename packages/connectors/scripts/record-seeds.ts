// Re-records seed fixtures. HN and RSS hit the real network; Reddit (app-only OAuth, with a crafted token
// endpoint), X and Slack (need credentials) use crafted responses in the real
// API shapes, captured through the real bridge so the request keys match.
//   npx tsx scripts/record-seeds.ts [name...]
import { writeFileSync } from "node:fs";
import { createHttpBridge, createTokenBucketLimiter, memoryRecorder, seedPackages, wasmDriver } from "../src/index";
import { crafted } from "./crafted";

const only = new Set(process.argv.slice(2));
for (const pkg of seedPackages()) {
  const name = pkg.manifest.name;
  if (only.size && !only.has(name)) continue;
  const rec = memoryRecorder("record");
  const dir = name === "x-search" ? "x" : name;
  const fake = crafted[dir];
  const bridge = createHttpBridge({
    manifest: pkg.manifest,
    getSecret: async (n) => `fake-${n.toLowerCase()}-value`,
    recorder: rec,
    rateLimiter: createTokenBucketLimiter({ maxWaitMs: 120_000 }),
    fetchImpl: fake ? (async (url: any, init: any) => fake(String(url), init)) as typeof fetch : undefined,
  });
  for (const ex of pkg.examples) {
    const res = await wasmDriver.run({ manifest: pkg.manifest, files: pkg.files, tool: ex.tool, input: ex.input, storage: {} }, bridge);
    console.log(name, ex.tool, res.ok ? "ok" : res.error);
  }
  for (const ex of pkg.watchExamples ?? []) {
    const res = await wasmDriver.runWatch!({ manifest: pkg.manifest, files: pkg.files, watch: ex.watch, state: {}, params: ex.params }, bridge);
    console.log(name, `watch ${ex.watch}`, res.ok ? `${res.events.length} events` : res.error);
  }
  const fixtures = rec.entries().map((e) => {
    let body = e.response.body;
    if (name === "hackernews") {
      const data = JSON.parse(body);
      for (const h of data.hits ?? []) delete h._highlightResult;
      body = JSON.stringify(data);
    }
    const ct = e.response.headers["content-type"];
    return { request: e.request, response: { status: e.response.status, headers: ct ? { "content-type": ct } : {}, body, truncated: e.response.truncated } };
  });
  writeFileSync(new URL(`../src/seed/${dir}/fixtures.json`, import.meta.url), JSON.stringify(fixtures, null, 2) + "\n");
}
