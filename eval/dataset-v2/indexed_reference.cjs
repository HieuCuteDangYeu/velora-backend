#!/usr/bin/env node
'use strict';
/**
 * For the new videos with no caption (referenceTier "none") that have speech, builds a second fixtures directory whose reference segments are the
 * indexed transcript segments (TranscriptionSegment rows of the active attempt, read-only SQL), tier "indexed", so that build-diverse-cases.cjs can
 * ask retrieval questions of them (`--tiers indexed`). Rows made this way are reported apart from caption-based rows (PREREG section 6).
 *
 *   node eval/dataset-v2/indexed_reference.cjs --run eval/results/freshness-v2/<ts> [--out test-data/reel-integration/diverse-v3-indexed]
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const HOST = arg('ssh', 'velora-homelab');
const remote = `export PATH=$PATH:/usr/local/bin; docker exec -i microservices-boilerplate-reel-indexing-postgres-1 sh -c 'PGAPPNAME=paper-snapshot PGOPTIONS="-c default_transaction_read_only=on" psql -U "$POSTGRES_USER" -d reel_indexing -At -F "|"'`;
const jsonRows = (q) => execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, remote], { encoding: 'utf8', input: `select row_to_json(t) from (${q}) t;`, timeout: 300000, maxBuffer: 1 << 28 })
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));

const base = path.resolve(arg('base', 'test-data/reel-integration/diverse-v3'));
const out = path.resolve(arg('out', 'test-data/reel-integration/diverse-v3-indexed'));
const run = path.resolve(arg('run', ''));
const manifest = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8'));
const reels = new Map(fs.readFileSync(path.join(run, 'freshness.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.reelId).map((r) => [r.guid, r.reelId]));
fs.mkdirSync(path.join(out, 'reference'), { recursive: true });
const fixtures = [];
const skipped = [];
for (const f of manifest.fixtures) {
  const guid = f.stratum.youtubeId;
  if (f.stratum.referenceTier !== 'none') continue;
  const reelId = reels.get(guid);
  if (!reelId) { skipped.push({ guid, why: 'not ingested' }); continue; }
  const segs = jsonRows(`select "startTime" as "startSec", "endTime" as "endSec", text from "TranscriptionSegment" where "reelId"='${reelId}' and "indexAttemptId" in (select "indexAttemptId" from "ReelDocument" where "reelId"='${reelId}' and "isActive") order by ordinal`)
    .filter((s) => String(s.text || '').trim());
  if (segs.length < 5) { skipped.push({ guid, why: `only ${segs.length} transcript segments` }); continue; }
  const fixture = { ...f, stratum: { ...f.stratum, referenceTier: 'indexed' } };
  fs.writeFileSync(path.join(out, 'reference', `${guid}.json`), `${JSON.stringify({ fixture, attribution: null, chapters: [], referenceSegments: segs })}\n`);
  fixtures.push(fixture);
}
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify({ version: 1, source: 'indexed transcript segments of the Goal 13A ingestion run', tag: manifest.tag, fixtures }, null, 1)}\n`);
console.log(JSON.stringify({ indexedFixtures: fixtures.length, skipped }));
