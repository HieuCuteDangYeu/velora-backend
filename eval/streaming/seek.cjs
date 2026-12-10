#!/usr/bin/env node
/* HLS seek accuracy for citations. Reads reel ids and start times from the Goal 4b `full`-config answers (local archive),
 * resolves each reel's HLS master key with ONE read-only SELECT on the content database (via ssh + docker exec, no writes),
 * fetches the public playlists and reports where a seek to the cited start lands on a segment boundary.
 * No answer, quote or reference text is read into the output: only reelId, start time and playlist numbers.
 *   node eval/streaming/seek.cjs --gen <gen dir with items/> [--n 50] [--out dir] [--ssh velora-homelab --container <postgres container> --db <name>] [--cdn https://...]
 * Offsets: `boundary` = start of the segment holding the cited time; `offset` = cited time minus that boundary, which is how far
 * before the cited moment a player that restarts at the segment start (no accurate seek) would begin. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function arg(name, def) { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : def; }

// Citations whose reel id is not a UUID are fixture-only reels (no stored HLS) and are left out.
// Deterministic sample: sort by sha256(reelId|start), take n distinct (reel, start) pairs.
function sample(citations, n) {
  const seen = new Set();
  return citations
    .filter((c) => /^[0-9a-f-]{36}$/i.test(c.reelId || '') && Number.isFinite(c.start) && !seen.has(`${c.reelId}|${c.start}`) && seen.add(`${c.reelId}|${c.start}`))
    .map((c) => ({ ...c, k: crypto.createHash('sha256').update(`${c.reelId}|${c.start}`).digest('hex') }))
    .sort((a, b) => (a.k < b.k ? -1 : 1))
    .slice(0, n)
    .map(({ k, ...c }) => c);
}

function parseTime(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const p = v.split(':').map(Number);
  return p.some(Number.isNaN) ? NaN : p.reduce((a, x) => a * 60 + x, 0);
}

function loadCitations(genDir) {
  const out = [];
  for (const f of fs.readdirSync(path.join(genDir, 'items'))) {
    if (!f.endsWith('.json')) continue;
    const r = JSON.parse(fs.readFileSync(path.join(genDir, 'items', f), 'utf8')).result;
    if (r.config !== 'full') continue;
    for (const c of r.citations || []) out.push({ reelId: c.reelId, start: parseTime(c.startTime), caseId: r.caseId });
  }
  return out;
}

// Pure: media playlist text -> [{start, dur}]; throws on a playlist without EXTINF entries.
function segmentsFrom(playlist) {
  const segs = [];
  let t = 0;
  for (const line of playlist.split(/\r?\n/)) {
    const m = /^#EXTINF:([0-9.]+)/.exec(line);
    if (m) { const dur = Number(m[1]); segs.push({ start: t, dur }); t += dur; }
  }
  if (!segs.length) throw new Error('no EXTINF entries');
  return segs;
}

// Pure: where does a seek to `t` land? null when t is past the end of the playlist.
function locate(segs, t) {
  const end = segs[segs.length - 1].start + segs[segs.length - 1].dur;
  if (t < 0 || t >= end) return null;
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].start <= t) lo = mid; else hi = mid - 1; }
  return { index: lo, boundary: segs[lo].start, segmentSeconds: segs[lo].dur, offset: t - segs[lo].start };
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function summarize(rows) {
  const offs = rows.map((r) => r.offset).sort((a, b) => a - b);
  const durs = rows.map((r) => r.segmentSeconds).sort((a, b) => a - b);
  return {
    n: rows.length,
    offsetSeconds: { min: offs[0], p50: quantile(offs, 0.5), p95: quantile(offs, 0.95), max: offs[offs.length - 1], mean: offs.reduce((a, x) => a + x, 0) / offs.length },
    segmentSeconds: { min: durs[0], median: quantile(durs, 0.5), max: durs[durs.length - 1] },
    shareOffsetOverOneSecond: offs.filter((x) => x > 1).length / offs.length,
  };
}

async function main() {
  const genDir = arg('gen');
  if (!genDir) throw new Error('--gen <dir with items/> is required');
  const n = Number(arg('n', '50'));
  const picked = sample(loadCitations(genDir), n);
  const ids = [...new Set(picked.map((c) => c.reelId))];
  const sql = `SET default_transaction_read_only=on; SELECT id, "hlsMasterKey", "outputDurationMs" FROM "Reel" WHERE id IN (${ids.map((i) => `'${i}'`).join(',')});`;
  // the SQL goes in on stdin, so no quoting layer touches it; psql runs inside the postgres container
  const raw = execFileSync('ssh', ['-o', 'BatchMode=yes', arg('ssh', 'velora-homelab'),
    `export PATH=$PATH:/usr/local/bin; docker exec -i ${arg('container')} sh -c 'psql -U "$POSTGRES_USER" -d ${arg('db')} -At -F "|"'`], { encoding: 'utf8', input: sql });
  const keys = new Map(raw.split('\n').map((l) => l.split('|')).filter((p) => p.length === 3 && ids.includes(p[0])).map((p) => [p[0], { key: p[1], durationMs: Number(p[2]) }]));
  const cdn = arg('cdn', process.env.R2_PUBLIC_DOMAIN || '').replace(/\/+$/, '');
  const rows = [], skipped = [];
  for (const c of picked) {
    const k = keys.get(c.reelId);
    if (!k || !k.key) { skipped.push({ reelId: c.reelId, why: 'no hlsMasterKey' }); continue; }
    try {
      const base = `${cdn}/${k.key.replace(/^\/+/, '')}`;
      const master = await (await fetch(base)).text();
      const variant = master.split(/\r?\n/).find((l) => l && !l.startsWith('#'));
      const mediaUrl = new URL(variant, base).toString();
      const segs = segmentsFrom(await (await fetch(mediaUrl)).text());
      const hit = locate(segs, c.start);
      if (!hit) { skipped.push({ reelId: c.reelId, why: 'start past playlist end' }); continue; }
      rows.push({ reelId: c.reelId, caseId: c.caseId, start: c.start, ...hit, playlistSeconds: segs[segs.length - 1].start + segs[segs.length - 1].dur });
    } catch (e) { skipped.push({ reelId: c.reelId, why: String(e.message).slice(0, 80) }); }
  }
  const out = arg('out');
  const result = { sampled: picked.length, measured: rows.length, skipped, summary: rows.length ? summarize(rows) : null, rows };
  if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'hls_seek.json'), JSON.stringify(result, null, 2) + '\n'); }
  console.log(JSON.stringify({ sampled: result.sampled, measured: result.measured, skipped: skipped.length, summary: result.summary }, null, 2));
}

module.exports = { sample, parseTime, segmentsFrom, locate, quantile, summarize };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
