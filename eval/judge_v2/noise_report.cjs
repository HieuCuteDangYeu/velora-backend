#!/usr/bin/env node
'use strict';
/**
 * Builds the noise table from the judge-noise run(s).
 *   node eval/judge_v2/noise_report.cjs --fixed <noise run dir> [--gen <noise run dir that judged regenerated answers>] [--out <dir>]
 * Per item and per row: SD (sample, n-1) and mean absolute pairwise difference (MAD) over the repeats; then the mean
 * over items with a bootstrap 95% CI (resampling items), and a paired old-vs-v2 difference. Nothing is estimated:
 * an item missing any repeat is dropped from its row and the row says how many items it has.
 */
const fs = require('node:fs');
const path = require('node:path');
const S = require('./lib/scoring.cjs');

const PASS = 0.7;
const num = (x) => typeof x === 'number' && Number.isFinite(x);

function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function bootstrapMean(xs, { seed = 20261207, n = 4000 } = {}) {
  if (!xs.length) return { mean: null, lo: null, hi: null };
  const rnd = mulberry32(seed);
  const means = [];
  for (let b = 0; b < n; b += 1) { let s = 0; for (let i = 0; i < xs.length; i += 1) s += xs[Math.floor(rnd() * xs.length)]; means.push(s / xs.length); }
  means.sort((a, b) => a - b);
  return { mean: S.mean(xs), lo: means[Math.floor(0.025 * n)], hi: means[Math.floor(0.975 * n)] };
}

function readItems(dir) { return fs.readdirSync(path.join(dir, 'items')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, 'items', f), 'utf8')).result); }

const avg = (xs) => { const v = xs.filter(num); return v.length ? S.mean(v) : null; };

/** score extractors: each takes a stored result and returns one number (or null) */
const OLD = { 'old: overall (mean of 3 dimensions)': (r) => r.score, 'old: factualCorrectness': (r) => r.dims.factualCorrectness, 'old: responseRelevancy': (r) => r.dims.responseRelevancy, 'old: faithfulness': (r) => r.dims.faithfulness };
const V2_FIRST = { 'v2 single judgement: combined': (r) => r.samples[0].score, 'v2 single judgement: claim faithfulness': (r) => r.samples[0].faithfulness, 'v2 single judgement: nugget recall': (r) => r.samples[0].recall };
const V2_FINAL = { 'v2 with borderline re-judging: combined': (r) => r.score, 'v2 with borderline re-judging: claim faithfulness': (r) => avg(r.samples.map((s) => s.faithfulness)), 'v2 with borderline re-judging: nugget recall': (r) => avg(r.samples.map((s) => s.recall)) };

/** groups: Map(caseId -> number[] of repeat scores). Returns per-item stats for items that have every repeat. */
function perItem(groups, repeats) {
  const out = new Map();
  for (const [caseId, xs] of groups) {
    if (xs.length !== repeats || !xs.every(num)) continue;
    out.set(caseId, { sd: S.sampleSd(xs), mad: S.meanAbsPairDiff(xs), mean: S.mean(xs), flip: new Set(xs.map((x) => x >= PASS)).size > 1, varied: S.sampleSd(xs) > 1e-12 });
  }
  return out;
}

function summarize(name, stats, extra = {}) {
  const items = [...stats.values()];
  const sd = bootstrapMean(items.map((i) => i.sd));
  const mad = bootstrapMean(items.map((i) => i.mad), { seed: 20261208 });
  const sorted = items.map((i) => i.sd).sort((a, b) => a - b);
  return { row: name, items: items.length, mean_score: items.length ? S.mean(items.map((i) => i.mean)) : null,
    mean_sd: sd.mean, sd_lo: sd.lo, sd_hi: sd.hi, mean_mad: mad.mean, mad_lo: mad.lo, mad_hi: mad.hi,
    median_sd: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
    items_with_any_change: items.length ? items.filter((i) => i.varied).length / items.length : null,
    pass_flip_rate: items.length ? items.filter((i) => i.flip).length / items.length : null, ...extra };
}

function groupBy(results, { kind, label, pick }) {
  const groups = new Map();
  for (const r of results.filter((x) => x.kind === kind && x.label === label).sort((a, b) => a.rep - b.rep)) {
    if (!groups.has(r.caseId)) groups.set(r.caseId, []);
    groups.get(r.caseId).push(pick(r));
  }
  return groups;
}

/** Per-case value across generation repeats: labels gen:<cond>:rep<k>, each judged once. */
function groupGen(results, { kind, cond, pick }) {
  const groups = new Map();
  for (const r of results.filter((x) => x.kind === kind && x.label.startsWith(`gen:${cond}:`)).sort((a, b) => a.label.localeCompare(b.label))) {
    if (!groups.has(r.caseId)) groups.set(r.caseId, []);
    groups.get(r.caseId).push(pick(r));
  }
  return groups;
}

function pairedDifference(a, b) {
  const ids = [...a.keys()].filter((id) => b.has(id));
  const d = ids.map((id) => a.get(id).mad - b.get(id).mad);
  return { items: ids.length, ...bootstrapMean(d, { seed: 20261209 }) };
}

function buildReport({ fixed, gen = [], judgeReps = 5, genReps = 3 }) {
  const rows = [];
  const stats = {};
  for (const [name, pick] of Object.entries({ ...OLD, ...V2_FIRST, ...V2_FINAL })) {
    const kind = name.startsWith('old') ? 'old' : 'v2';
    stats[name] = perItem(groupBy(fixed, { kind, label: 'fixed', pick }), judgeReps);
    const rejudged = kind === 'v2' && name.includes('borderline')
      ? { rejudged_items_per_repeat: fixed.filter((r) => r.kind === 'v2' && r.label === 'fixed' && r.rep === 1).filter((r) => r.rejudged).length } : {};
    rows.push(summarize(`judge noise (5 repeats, fixed answers) | ${name}`, stats[name], rejudged));
  }
  const conds = [...new Set(gen.filter((r) => r.label.startsWith('gen:')).map((r) => r.label.split(':')[1]))].sort();
  const genStats = {};
  for (const cond of conds) {
    for (const [name, pick] of Object.entries({ 'old: overall': OLD['old: overall (mean of 3 dimensions)'], 'v2 with borderline re-judging: combined': V2_FINAL['v2 with borderline re-judging: combined'], 'v2 single judgement: combined': V2_FIRST['v2 single judgement: combined'] })) {
      const kind = name.startsWith('old') ? 'old' : 'v2';
      const s = perItem(groupGen(gen, { kind, cond, pick }), genReps);
      genStats[`${cond}|${name}`] = s;
      rows.push(summarize(`answer regeneration (${genReps} regenerations, ${cond}, each judged once) | ${name}`, s));
    }
  }
  const paired = {
    'single judgement v2 vs old (MAD v2 - old)': pairedDifference(stats['v2 single judgement: combined'], stats['old: overall (mean of 3 dimensions)']),
    'v2 with borderline vs old (MAD v2 - old)': pairedDifference(stats['v2 with borderline re-judging: combined'], stats['old: overall (mean of 3 dimensions)']),
  };
  return { rows, paired, conditions: conds };
}

const f = (x, d = 3) => (num(x) ? x.toFixed(d) : '');
function toCsv(rows) {
  const cols = ['row', 'items', 'mean_score', 'mean_sd', 'sd_lo', 'sd_hi', 'mean_mad', 'mad_lo', 'mad_hi', 'median_sd', 'items_with_any_change', 'pass_flip_rate', 'rejudged_items_per_repeat'];
  return `${cols.join(',')}\n${rows.map((r) => cols.map((c) => (c === 'row' ? `"${r[c]}"` : num(r[c]) ? (Number.isInteger(r[c]) ? r[c] : r[c].toFixed(4)) : '')).join(',')).join('\n')}\n`;
}
function toMarkdown(rep) {
  const lines = ['| Row | Items | Mean score | Mean SD [95% CI] | Mean abs. difference [95% CI] | Items that changed | Pass/fail flips |', '|---|---|---|---|---|---|---|'];
  for (const r of rep.rows) lines.push(`| ${r.row} | ${r.items} | ${f(r.mean_score)} | ${f(r.mean_sd)} [${f(r.sd_lo)}, ${f(r.sd_hi)}] | ${f(r.mean_mad)} [${f(r.mad_lo)}, ${f(r.mad_hi)}] | ${f(r.items_with_any_change, 2)} | ${f(r.pass_flip_rate, 2)} |`);
  lines.push('', 'Paired difference in per-item mean absolute difference (negative = Judge v2 is less noisy):');
  for (const [k, v] of Object.entries(rep.paired)) lines.push(`- ${k}: ${f(v.mean)} [95% CI ${f(v.lo)}, ${f(v.hi)}] over ${v.items} items`);
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const a = {}; for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[++i];
  if (!a.fixed) throw new Error('usage: noise_report.cjs --fixed <run dir> [--gen <run dir>] [--out <dir>]');
  const rep = buildReport({ fixed: readItems(a.fixed), gen: a.gen ? readItems(a.gen) : [] });
  const out = path.resolve(a.out ?? path.join(a.fixed, 'report'));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'table.csv'), toCsv(rep.rows));
  fs.writeFileSync(path.join(out, 'table.md'), toMarkdown(rep));
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(rep, null, 2));
  console.log(toMarkdown(rep));
  console.log(`written to ${out}`);
}

if (require.main === module) { try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); } }
module.exports = { buildReport, perItem, bootstrapMean, summarize, toCsv };
