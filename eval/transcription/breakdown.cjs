#!/usr/bin/env node
/* Per-language and per-question-type retrieval difference between two diverse-live-eval result files (same cases),
 * with a paired bootstrap interval per cell.   node eval/transcription/breakdown.cjs <a.json> <b.json> [--stage rerank] [--out file.csv] */
'use strict';
const fs = require('node:fs');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const [fa, fb] = process.argv.slice(2, 4);
const stage = arg('stage', 'rerank');
const a = JSON.parse(fs.readFileSync(fa, 'utf8')); const b = JSON.parse(fs.readFileSync(fb, 'utf8'));
const byId = new Map(b.perCase.map((c) => [c.id, c]));
const tag = (c, p) => (c.tags.find((t) => t.startsWith(`${p}:`)) || `${p}:?`).slice(p.length + 1);
let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
function cell(rows, key) {
  const d = rows.map(([x, y]) => (y[stage]?.[key] ?? y.retrieval?.[key]) - (x[stage]?.[key] ?? x.retrieval?.[key]));
  const n = d.length; const mean = d.reduce((s, v) => s + v, 0) / n;
  const boots = [];
  for (let i = 0; i < 2000; i++) { let s = 0; for (let j = 0; j < n; j++) s += d[Math.floor(rnd() * n)]; boots.push(s / n); }
  boots.sort((p, q) => p - q);
  const am = rows.reduce((s, [x]) => s + (x[stage]?.[key] ?? x.retrieval?.[key]), 0) / n;
  return { n, a: am, b: am + mean, diff: mean, lo: boots[Math.floor(0.025 * 2000)], hi: boots[Math.floor(0.975 * 2000)] };
}
const pairs = a.perCase.filter((c) => byId.has(c.id)).map((c) => [c, byId.get(c.id)]);
const lines = ['group,value,n,metric,a,b,diff,ci_lo,ci_hi'];
const groups = { all: () => 'all', language: ([c]) => tag(c, 'lang'), type: ([c]) => c.type, tier: ([c]) => tag(c, 'tier') };
for (const [g, fn] of Object.entries(groups)) {
  const m = new Map(); for (const p of pairs) { const k = fn(p); (m.get(k) || m.set(k, []).get(k)).push(p); }
  for (const [k, rows] of [...m].sort()) for (const key of ['rr', 'recall5']) {
    const r = cell(rows, key);
    lines.push([g, k, r.n, key, r.a.toFixed(4), r.b.toFixed(4), r.diff.toFixed(4), r.lo.toFixed(4), r.hi.toFixed(4)].join(','));
  }
}
if (arg('out')) fs.writeFileSync(arg('out'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
