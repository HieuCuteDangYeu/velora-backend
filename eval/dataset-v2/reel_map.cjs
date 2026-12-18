#!/usr/bin/env node
'use strict';
/**
 * Writes .benchmarks/dataset-v2/reel-map-v3.json (fixtureId -> reel) from the Goal 13A ingestion run, in the shape of .benchmarks/diverse-reel-map.json,
 * so the retrieval runner can resolve a row's fixtureId to the production reel. The map names private test reels, so it stays in .benchmarks.
 *   node eval/dataset-v2/reel_map.cjs --run eval/results/freshness-v2/<ts>
 */
const fs = require('node:fs');
const path = require('node:path');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const run = path.resolve(arg('run', ''));
const rows = fs.readFileSync(path.join(run, 'freshness.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const entries = {};
for (const r of rows) {
  entries[`diverse-${r.guid}`] = [{ reelId: r.reelId, runId: path.basename(run), success: !r.failed && !r.timedOut, error: r.failed ? r.failed.message : null,
    processingMs: (r.timestamps.indexCompleted ?? r.timestamps.projected) - r.uploadStartLocal, uploadedAt: r.startedAt }];
}
const out = path.resolve('.benchmarks/dataset-v2/reel-map-v3.json');
fs.writeFileSync(out, `${JSON.stringify({ version: '1', tag: 'bench-diverse-v3', entries, deleted: [] }, null, 2)}\n`);
console.log(JSON.stringify({ reels: rows.length, out: path.relative(process.cwd(), out) }));
