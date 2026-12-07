#!/usr/bin/env node
'use strict';
/**
 * Builds the noise table from the judge-noise run(s).
 *   node eval/judge_v2/noise_report.cjs --fixed <noise run dir> [--gen <noise run dir that judged regenerated answers>]
 *        [--unseen-without <earlier run dir whose cases were inspected>] [--out <dir>]
 * --unseen-without adds a second table restricted to cases that were NOT looked at while the judge prompt was changed.
 * Per item and per row: SD (sample, n-1) and mean absolute pairwise difference (MAD) over the repeats; then the mean
 * over items with a bootstrap 95% CI (resampling items), and a paired old-vs-v2 difference. Nothing is estimated:
 * an item missing any repeat is dropped from its row and the row says how many items it has.
 * The headline is the PAIRED per-item difference, Judge v2 minus old, on the same items (MAD, RMS SD, pass/fail flips).
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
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
    // root-mean-square SD weighs rare large jumps; it is what sets the standard error of a build comparison
    rms_sd: items.length ? Math.sqrt(S.mean(items.map((i) => i.sd ** 2))) : null,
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

const CONTROL = { 'control (old prompts on the v2 model): overall': (r) => r.score };

const rms = (xs) => Math.sqrt(S.mean(xs.map((x) => x * x)));
/** What each measure is for a set of items, as a function of the per-item stats. */
const MEASURES = {
  mad: { label: 'mean abs. difference', of: (items) => S.mean(items.map((i) => i.mad)) },
  rmsSd: { label: 'RMS SD', of: (items) => rms(items.map((i) => i.sd)) },
  flipRate: { label: 'pass/fail flip rate', of: (items) => S.mean(items.map((i) => (i.flip ? 1 : 0))) },
};

/** a minus b for every measure, on the items both have, with a bootstrap 95% CI over items (the same draws for a and b). */
function pairedMeasures(a, b, { seed = 20261209, n = 4000 } = {}) {
  const ids = [...a.keys()].filter((id) => b.has(id));
  if (!ids.length) return { items: 0 };
  const pairs = ids.map((id) => [a.get(id), b.get(id)]);
  const diff = (sample, m) => m.of(sample.map((p) => p[0])) - m.of(sample.map((p) => p[1]));
  const rnd = mulberry32(seed);
  const draws = Object.fromEntries(Object.keys(MEASURES).map((k) => [k, []]));
  for (let r = 0; r < n; r += 1) {
    const sample = pairs.map(() => pairs[Math.floor(rnd() * pairs.length)]);
    for (const [k, m] of Object.entries(MEASURES)) draws[k].push(diff(sample, m));
  }
  const out = { items: ids.length };
  for (const [k, m] of Object.entries(MEASURES)) {
    const sorted = draws[k].sort((x, y) => x - y);
    out[k] = { a: m.of(pairs.map((p) => p[0])), b: m.of(pairs.map((p) => p[1])), diff: diff(pairs, m), lo: sorted[Math.floor(0.025 * n)], hi: sorted[Math.floor(0.975 * n)] };
  }
  return out;
}

/** Every measure of every comparison where `a` (the first named) is noisier than `b`. */
function worseThan(comparisons) {
  return Object.entries(comparisons).flatMap(([name, c]) => Object.entries(MEASURES)
    .filter(([k]) => c[k] && c[k].diff > 1e-12)
    .map(([k, m]) => ({ comparison: name, measure: m.label, diff: c[k].diff, lo: c[k].lo, hi: c[k].hi, clear: c[k].lo > 0 })));
}

/** Judge-free citation metrics on the fixed answers (one value per case; judge repeats do not change them). */
function citationSummary(fixed) {
  const rows = fixed.filter((r) => r.kind === 'v2' && r.label === 'fixed' && r.rep === 1 && r.citationMetrics).map((r) => r.citationMetrics);
  const of = (k) => { const v = rows.map((m) => m[k]).filter(num); return { cases: v.length, mean: v.length ? S.mean(v) : null }; };
  return rows.length ? { goldOverlapShare: of('goldOverlapShare'), bestGoldIou: of('bestGoldIou') } : null;
}

const GEN_PICKS = {
  'old: overall': ['old', OLD['old: overall (mean of 3 dimensions)']],
  'v2 single judgement: combined': ['v2', V2_FIRST['v2 single judgement: combined']],
  'v2 single judgement: claim faithfulness': ['v2', V2_FIRST['v2 single judgement: claim faithfulness']],
  'v2 single judgement: nugget recall': ['v2', V2_FIRST['v2 single judgement: nugget recall']],
};
const FIXED_OF_GEN = { 'old: overall': 'old: overall (mean of 3 dimensions)' };

/**
 * Splits the spread across regenerations (judged once each) into the judge's part and the answer model's part:
 * var(regenerated, judged once) = var(generation) + var(judge), over the same cases. The judge's part is taken from the
 * fixed-answer repeats, whose answers differ from the regenerated ones, so this is an approximation. A negative
 * difference is reported as 0.
 */
function decompose(judgeStats, genStats) {
  const ids = [...genStats.keys()].filter((id) => judgeStats.has(id));
  if (!ids.length) return null;
  const judgeVar = S.mean(ids.map((id) => judgeStats.get(id).sd ** 2));
  const totalVar = S.mean(ids.map((id) => genStats.get(id).sd ** 2));
  return { items: ids.length, judge_sd_rms: Math.sqrt(judgeVar), total_sd_rms: Math.sqrt(totalVar), generation_sd_rms: Math.sqrt(Math.max(0, totalVar - judgeVar)) };
}

function buildReport({ fixed, gen = [], judgeReps = 5, genReps = 3, only = null }) {
  const keep = (r) => !only || only.has(r.caseId);
  fixed = fixed.filter(keep);
  gen = gen.filter(keep);
  const rows = [];
  const stats = {};
  const hasControl = fixed.some((r) => r.kind === 'oldctl');
  for (const [name, pick] of Object.entries({ ...OLD, ...(hasControl ? CONTROL : {}), ...V2_FIRST, ...V2_FINAL })) {
    const kind = name.startsWith('old') ? 'old' : name.startsWith('control') ? 'oldctl' : 'v2';
    stats[name] = perItem(groupBy(fixed, { kind, label: 'fixed', pick }), judgeReps);
    rows.push(summarize(`judge noise (${judgeReps} repeats, fixed answers) | ${name}`, stats[name]));
  }
  const old = stats['old: overall (mean of 3 dimensions)'];
  const comparisons = {
    'fixed answers: Judge v2 (with re-judging) minus old': pairedMeasures(stats['v2 with borderline re-judging: combined'], old),
    'fixed answers: Judge v2 (single judgement) minus old': pairedMeasures(stats['v2 single judgement: combined'], old),
  };
  if (hasControl) {
    const ctl = stats['control (old prompts on the v2 model): overall'];
    comparisons['fixed answers: control minus old (model only)'] = pairedMeasures(ctl, old);
    comparisons['fixed answers: Judge v2 (with re-judging) minus control (same model)'] = pairedMeasures(stats['v2 with borderline re-judging: combined'], ctl);
  }
  const conds = [...new Set(gen.filter((r) => r.label.startsWith('gen:')).map((r) => r.label.split(':')[1]))].sort();
  const decomposition = {};
  for (const cond of conds) {
    const byName = {};
    for (const [name, [kind, pick]] of Object.entries(GEN_PICKS)) {
      const s = perItem(groupGen(gen, { kind, cond, pick }), genReps);
      byName[name] = s;
      rows.push(summarize(`answer regeneration (${genReps} regenerations, ${cond}, each judged once) | ${name}`, s));
      decomposition[`${cond} | ${name}`] = decompose(stats[FIXED_OF_GEN[name] ?? name], s);
    }
    comparisons[`${cond} regenerations (generation + judge noise): Judge v2 (single judgement) minus old`] = pairedMeasures(byName['v2 single judgement: combined'], byName['old: overall']);
  }
  const paired = {
    'single judgement v2 vs old (MAD v2 - old)': pairedDifference(stats['v2 single judgement: combined'], stats['old: overall (mean of 3 dimensions)']),
    'v2 with borderline vs old (MAD v2 - old)': pairedDifference(stats['v2 with borderline re-judging: combined'], stats['old: overall (mean of 3 dimensions)']),
  };
  const v2 = fixed.filter((r) => r.kind === 'v2' && r.label === 'fixed');
  const rejudged = { judgements: v2.length, rejudged: v2.filter((r) => r.rejudged).length, cases: new Set(v2.map((r) => r.caseId)).size, casesEverRejudged: new Set(v2.filter((r) => r.rejudged).map((r) => r.caseId)).size };
  return { rows, paired, comparisons, decomposition, rejudged, conditions: conds, citations: citationSummary(fixed) };
}

/**
 * A second, independent judge-noise measurement: cases whose regenerations are word-for-word identical, so any spread of
 * the single judgements is judge noise, on answers the judge prompt was never adjusted on.
 */
function identicalNoise(genJudged, genAnswers, { cond = 't0', genReps = 3 } = {}) {
  const texts = new Map();
  for (const a of genAnswers.filter((x) => x.condition === cond)) { if (!texts.has(a.caseId)) texts.set(a.caseId, []); texts.get(a.caseId).push(a.answer); }
  const same = new Set([...texts].filter(([, t]) => t.length === genReps && new Set(t).size === 1).map(([id]) => id));
  const judged = genJudged.filter((r) => same.has(r.caseId));
  const stats = {};
  const rows = Object.entries(GEN_PICKS).map(([name, [kind, pick]]) => {
    stats[name] = perItem(groupGen(judged, { kind, cond, pick }), genReps);
    return summarize(`judge noise (${genReps} judgements of identical ${cond} regenerations) | ${name}`, stats[name]);
  });
  return { cases: same.size, ofCases: texts.size, rows, paired: pairedDifference(stats['v2 single judgement: combined'], stats['old: overall']),
    comparison: pairedMeasures(stats['v2 single judgement: combined'], stats['old: overall']) };
}

const f = (x, d = 3) => (num(x) ? x.toFixed(d) : '');
function toCsv(rows) {
  const cols = ['row', 'items', 'mean_score', 'mean_sd', 'sd_lo', 'sd_hi', 'mean_mad', 'mad_lo', 'mad_hi', 'rms_sd', 'median_sd', 'items_with_any_change', 'pass_flip_rate'];
  return `${cols.join(',')}\n${rows.map((r) => cols.map((c) => (c === 'row' ? `"${r[c]}"` : num(r[c]) ? (Number.isInteger(r[c]) ? r[c] : r[c].toFixed(4)) : '')).join(',')).join('\n')}\n`;
}
function toMarkdown(rep) {
  const lines = ['| Row | Items | Mean score | Mean SD [95% CI] | Mean abs. difference [95% CI] | RMS SD | Items that changed | Pass/fail flips |', '|---|---|---|---|---|---|---|---|'];
  for (const r of rep.rows) lines.push(`| ${r.row} | ${r.items} | ${f(r.mean_score)} | ${f(r.mean_sd)} [${f(r.sd_lo)}, ${f(r.sd_hi)}] | ${f(r.mean_mad)} [${f(r.mad_lo)}, ${f(r.mad_hi)}] | ${f(r.rms_sd)} | ${f(r.items_with_any_change, 2)} | ${f(r.pass_flip_rate, 2)} |`);
  lines.push('', 'Paired difference in per-item mean absolute difference (negative = Judge v2 is less noisy):');
  for (const [k, v] of Object.entries(rep.paired)) lines.push(`- ${k}: ${f(v.mean)} [95% CI ${f(v.lo)}, ${f(v.hi)}] over ${v.items} items`);
  if (rep.rejudged?.judgements) lines.push('', `Borderline re-judging: ${rep.rejudged.rejudged} of ${rep.rejudged.judgements} fixed-answer judgements were re-judged (${rep.rejudged.casesEverRejudged} of ${rep.rejudged.cases} cases at least once).`);
  const parts = Object.entries(rep.decomposition ?? {}).filter(([, v]) => v);
  if (parts.length) {
    lines.push('', 'Noise split (root-mean-square SD per item; generation = sqrt(total^2 - judge^2), approximate):', '', '| Condition and score | Items | Judge | Regenerated, judged once | Generation only |', '|---|---|---|---|---|');
    for (const [k, v] of parts) lines.push(`| ${k.replace('|', '/')} | ${v.items} | ${f(v.judge_sd_rms)} | ${f(v.total_sd_rms)} | ${f(v.generation_sd_rms)} |`);
  }
  return `${lines.join('\n')}\n`;
}

const DROPPED = [
  'Citation recall (judge-v2.3): with no per-claim citation markers it repeated claim faithfulness.',
  'Judged citation precision (judge-v2.3): "supports any claim" was 1.000 on every case. Replaced by gold overlap and IoU, computed in code.',
];

const ci = (c) => `${f(c.diff)} [95% CI ${f(c.lo)}, ${f(c.hi)}]`;

/** The top of the report: the paired difference first, where v2 is worse, the model confound, what was dropped. */
function headline(rep, models = {}) {
  const main = rep.comparisons['fixed answers: Judge v2 (with re-judging) minus old'];
  if (!main?.items) return '';
  const lines = ['# Judge noise: Judge v2 against the old judge', '',
    `**Paired difference in per-item mean absolute difference, Judge v2 minus old, same ${main.items} answers: ${ci(main.mad)}.** Negative means Judge v2 is less noisy.`, '',
    '| Comparison (first minus second) | Items | Mean abs. difference | RMS SD | Pass/fail flip rate |', '|---|---|---|---|---|'];
  for (const [name, c] of Object.entries(rep.comparisons)) if (c.items) lines.push(`| ${name} | ${c.items} | ${ci(c.mad)} | ${ci(c.rmsSd)} | ${ci(c.flipRate)} |`);
  const worse = worseThan(Object.fromEntries(Object.entries(rep.comparisons).filter(([n]) => /Judge v2/.test(n))));
  lines.push('', '## Where Judge v2 is worse', '');
  if (!worse.length) lines.push('On none of the measures above.');
  for (const w of worse) lines.push(`- ${w.measure}, ${w.comparison}: ${ci(w)}${w.clear ? ' (interval excludes 0)' : ' (interval includes 0)'}`);
  const control = rep.comparisons['fixed answers: control minus old (model only)'];
  lines.push('', '## Model confound', '',
    `The old judge is \`${models.oldJudge}\` (default sampling); Judge v2 is \`${models.judge}\` at temperature 0. Their difference mixes method and model.`,
    control?.items ? `The control row runs the old prompts on \`${models.judge}\`: model alone changes the mean abs. difference by ${ci(control.mad)}.` : 'No control row was run, so this is a limitation: the difference cannot be attributed to the method.',
    '', '## Dropped metrics', '', ...DROPPED.map((d) => `- ${d}`));
  if (rep.citations) lines.push('', `Citations of the fixed answers (not judged): gold overlap share ${f(rep.citations.goldOverlapShare.mean)} over ${rep.citations.goldOverlapShare.cases} cases, best-citation IoU ${f(rep.citations.bestGoldIou.mean)} over ${rep.citations.bestGoldIou.cases}. Regenerated answers keep the saved citations.`);
  return `${lines.join('\n')}\n\n## All rows\n\n`;
}

function main(argv) {
  const a = {}; for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[++i];
  if (!a.fixed) throw new Error('usage: noise_report.cjs --fixed <run dir> [--gen <run dir>] [--out <dir>]');
  const fixed = readItems(a.fixed);
  const gen = a.gen ? a.gen.split(',').flatMap(readItems) : []; // one run per regeneration condition, comma separated
  const rep = buildReport({ fixed, gen });
  const identical = a.identical ? identicalNoise(gen, readItems(a.identical)) : null;
  if (identical) {
    rep.rows.push(...identical.rows);
    rep.comparisons[`identical t0 regenerations (${identical.cases} cases, judge noise): Judge v2 (single judgement) minus old`] = identical.comparison;
  }
  let unseen = null;
  if (a['unseen-without']) {
    const seen = new Set(readItems(a['unseen-without']).filter((r) => r.kind === 'v2').map((r) => r.caseId));
    unseen = buildReport({ fixed, gen, only: new Set(fixed.map((r) => r.caseId).filter((id) => !seen.has(id))) });
  }
  // Default output: eval/results/judge-v2-report/<timestamp>/ with a manifest naming the source runs.
  const sourceFile = path.join(a.fixed, 'manifest.json');
  const source = fs.existsSync(sourceFile) ? JSON.parse(fs.readFileSync(sourceFile, 'utf8')) : null;
  let run = null;
  if (!a.out) {
    const rel = (d) => path.relative(harness.REPO_ROOT, path.resolve(d));
    run = harness.openRun({ goal: 'judge-v2-report', flags: { judgeVersion: source.flags.judgeVersion, fixed: rel(a.fixed), gen: a.gen ? a.gen.split(',').map(rel) : [], unseenWithout: a['unseen-without'] ? rel(a['unseen-without']) : null, identical: a.identical ? rel(a.identical) : null, nuggets: source.flags.nuggets },
      models: source.models, prompts: source.prompts, dataset: source.dataset });
  }
  const out = run ? run.dir : path.resolve(a.out);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'table.csv'), toCsv(rep.rows));
  const note = identical
    ? `\nIdentical regenerations: ${identical.cases} of ${identical.ofCases} cases. Paired MAD v2 - old on them: ${f(identical.paired.mean)} [95% CI ${f(identical.paired.lo)}, ${f(identical.paired.hi)}] over ${identical.paired.items} items.\n`
    : '';
  fs.writeFileSync(path.join(out, 'table.md'), headline(rep, source?.models) + toMarkdown(rep) + note);
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ ...rep, unseen, identical }, null, 2));
  if (unseen) {
    fs.writeFileSync(path.join(out, 'table-unseen.csv'), toCsv(unseen.rows));
    fs.writeFileSync(path.join(out, 'table-unseen.md'), toMarkdown(unseen));
  }
  console.log(headline(rep, source?.models) + toMarkdown(rep) + note);
  if (unseen) console.log(`--- cases not inspected while the prompt was changed ---\n${toMarkdown(unseen)}`);
  if (run) run.finish([]);
  console.log(`written to ${out}`);
}

if (require.main === module) { try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); } }
module.exports = { pairedMeasures, worseThan, headline, identicalNoise, buildReport, perItem, bootstrapMean, summarize, toCsv, toMarkdown, decompose };
