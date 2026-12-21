#!/usr/bin/env node
'use strict';
// Prints {caseId: [reel ids]} of the mixed:4 scope the collector used (the same deterministic draw as eval/rag/diverse-live-eval.cjs scopeFor).
// usage: node scope_reels.cjs <cases.jsonl> <reel-map.json> [mixed:4]
const fs = require('node:fs');
const path = require('node:path');
const div = require(path.join(__dirname, '../rag/diverse-live-eval.cjs'));
const [cases, mapFile, scope = 'mixed:4'] = process.argv.slice(2);
const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
const out = {};
for (const line of fs.readFileSync(cases, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const row = JSON.parse(line);
  if (!div.resolveReelId(map, row.fixtureId)) continue;
  out[row.id] = div.scopeFor(scope, row, map);
}
process.stdout.write(JSON.stringify(out));
