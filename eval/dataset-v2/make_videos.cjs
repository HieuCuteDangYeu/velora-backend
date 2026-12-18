#!/usr/bin/env node
'use strict';
/**
 * Writes <fixtures dir>/videos.json for eval/streaming/freshness.cjs from rag-diverse-sources-v3.json and the prepared fixtures:
 * the harness uploads one video at a time, shortLane = 180 s or less (short media lane), long = the long lane. Order inside a group is the
 * selection hash order (PREREG 5.7), so the upload order is fixed in advance and does not depend on any result.
 *   node eval/dataset-v2/make_videos.cjs [--dir test-data/reel-integration/diverse-v3]
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const dir = path.resolve(arg('dir', 'test-data/reel-integration/diverse-v3'));
const sources = JSON.parse(fs.readFileSync(path.resolve('eval/rag/datasets/rag-diverse-sources-v3.json'), 'utf8')).sources;
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).fixtures;
const byId = new Map(manifest.map((f) => [f.stratum.youtubeId, f]));
const out = [];
for (const s of sources) {
  const f = byId.get(s.youtubeId);
  if (!f) throw new Error(`not prepared: ${s.youtubeId}`);
  const file = path.join(dir, f.file);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const durationSeconds = f.durationSec;
  out.push({ group: durationSeconds <= 180 ? 'shortLane' : 'long', guid: s.youtubeId, title: s.title, page: s.url, durationSeconds, localFile: f.file, sha256,
    hasAudio: f.stratum.hasAudioTrack, cell: s.cell, hashRank: s.hashRank, licence: s.license, uploader: s.uploader });
}
out.sort((a, b) => a.group.localeCompare(b.group) === 0 ? a.hashRank.localeCompare(b.hashRank) : (a.group === 'shortLane' ? -1 : 1));
fs.writeFileSync(path.join(dir, 'videos.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({ videos: out.length, shortLane: out.filter((v) => v.group === 'shortLane').length, long: out.filter((v) => v.group === 'long').length, totalMB: Math.round(out.reduce((a, v) => a + fs.statSync(path.join(dir, v.localFile)).size, 0) / 1e6) }));
