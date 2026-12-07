#!/usr/bin/env node
'use strict';
/**
 * Offline experiment `retrieval-scope`: how much does whole-index search lose
 * to competing reels, and is the loss "wrong reel" or "wrong moment"?
 *
 * Input: two saved raw runs of eval/rag/diverse-live-eval.cjs over the same
 * cases, one scoped to the gold reel (`reel`), one over the whole index
 * (`whole`). Nothing is re-run: no model, no index, no network.
 *
 * Rule 6: only DEV videos are analysed. Held-out rows are filtered out before
 * any statistic is computed; the held-out aggregates stored in the run files are
 * never read. Intervals are a cluster bootstrap over VIDEOS, because questions
 * on one video are not independent.
 *
 *   node eval/retrieval-scope/analyze.cjs \
 *     --reel .benchmarks/diverse-run6-reel.json --whole .benchmarks/diverse-run6-whole.json \
 *     [--resume eval/results/retrieval-scope/<timestamp>] [--boot 5000] [--seed 20261207]
 */
const fs = require('node:fs');
const path = require('node:path');
const h = require('../lib/run-harness.cjs');
const { selectSplit, assertVideoLevelSplit } = require('../lib/splits.cjs');

const GOAL = 'retrieval-scope';
const METRICS = ['rr', 'recall1', 'recall5', 'recall10', 'reelRecall5'];

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  return a;
}

/** Small seeded PRNG (mulberry32) so the intervals are reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const tag = (row, key) => ((row.tags || []).find((t) => t.startsWith(`${key}:`)) || '').slice(key.length + 1);

/** Per-case record joined across the two scopes. */
function joinCases(reelRun, wholeRun) {
  const whole = new Map(wholeRun.perCase.map((r) => [r.id, r]));
  return reelRun.perCase.map((r) => {
    const w = whole.get(r.id);
    if (!w) throw new Error(`case ${r.id} missing from the whole-index run`);
    return {
      id: r.id, split: r.split, video: r.fixtureId, type: tag(r, 'type'), band: tag(r, 'band'), genre: tag(r, 'genre'),
      reel: pick(r.retrieval), whole: pick(w.retrieval),
    };
  });
}
const pick = (m) => Object.fromEntries(METRICS.map((k) => [k, m[k]]));

/** Mean of `f` over rows, with a 95% cluster-bootstrap CI over videos. */
function clusterStat(rows, f, { boot, seed }) {
  const byVideo = new Map();
  for (const r of rows) (byVideo.get(r.video) || byVideo.set(r.video, []).get(r.video)).push(f(r));
  const groups = [...byVideo.values()];
  const point = mean(rows.map(f));
  const rand = rng(seed);
  const draws = [];
  for (let b = 0; b < boot; b += 1) {
    let sum = 0, n = 0;
    for (let i = 0; i < groups.length; i += 1) {
      const g = groups[Math.floor(rand() * groups.length)];
      for (const v of g) { sum += v; n += 1; }
    }
    draws.push(sum / n);
  }
  draws.sort((a, b) => a - b);
  return { n: rows.length, videos: groups.length, value: point, lo: draws[Math.floor(0.025 * boot)], hi: draws[Math.ceil(0.975 * boot) - 1] };
}

const round = (x) => Math.round(x * 1e4) / 1e4;
function fmt(s) { return { n: s.n, videos: s.videos, value: round(s.value), ci95: [round(s.lo), round(s.hi)] }; }

function summarize(items, opts) {
  const rows = items.map((x) => x.result);
  const out = { overall: {}, paired: {}, failureDecomposition: {}, byType: {}, byBand: {} };
  for (const m of METRICS) {
    out.overall[m] = { reel: fmt(clusterStat(rows, (r) => r.reel[m], opts)), whole: fmt(clusterStat(rows, (r) => r.whole[m], opts)) };
    out.paired[m] = fmt(clusterStat(rows, (r) => r.whole[m] - r.reel[m], opts));
  }
  // Whole-index recall@5 failures split into: right reel is not in the top 5, vs right reel but wrong moment.
  const dec = (r) => (r.whole.recall5 > 0 ? 'hit' : r.whole.reelRecall5 > 0 ? 'right_reel_wrong_moment' : 'wrong_reel');
  for (const k of ['hit', 'right_reel_wrong_moment', 'wrong_reel']) out.failureDecomposition[k] = fmt(clusterStat(rows, (r) => (dec(r) === k ? 1 : 0), opts));
  const MIN = 15;
  for (const [key, dest] of [['type', out.byType], ['band', out.byBand]]) {
    for (const v of [...new Set(rows.map((r) => r[key]))].sort()) {
      const sub = rows.filter((r) => r[key] === v);
      dest[v] = {
        n: sub.length, videos: new Set(sub.map((r) => r.video)).size, indicative: sub.length < MIN,
        reelRecall5: round(mean(sub.map((r) => r.reel.recall5))), wholeRecall5: round(mean(sub.map((r) => r.whole.recall5))),
        wholeWrongReel: round(mean(sub.map((r) => (dec(r) === 'wrong_reel' ? 1 : 0)))),
        wholeRightReelWrongMoment: round(mean(sub.map((r) => (dec(r) === 'right_reel_wrong_moment' ? 1 : 0)))),
      };
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.reel || !args.whole) throw new Error('usage: --reel <run.json> --whole <run.json>');
  const boot = Number(args.boot || 5000);
  const seed = Number(args.seed || 20261207);
  const reelRun = JSON.parse(fs.readFileSync(args.reel, 'utf8'));
  const wholeRun = JSON.parse(fs.readFileSync(args.whole, 'utf8'));
  if (reelRun.meta.casesSha256 !== wholeRun.meta.casesSha256) throw new Error('the two runs used different case files');
  if (reelRun.meta.scope !== 'reel' || wholeRun.meta.scope !== 'whole') throw new Error('expected a reel run and a whole run');

  const all = joinCases(reelRun, wholeRun);
  assertVideoLevelSplit(all, { videoOf: (r) => r.video });
  const dev = selectSplit(all, 'dev'); // held-out rows are dropped here, before any statistic

  const run = h.openRun({
    goal: GOAL,
    resumeDir: args.resume,
    flags: { boot, seed, split: 'dev', source: 'saved-runs', searchLimit: reelRun.meta.searchLimit, rerankTop: reelRun.meta.rerankTop },
    // No model is called. These are the index/model facts the saved runs themselves report.
    models: { calledByThisExperiment: 'none', indexVersions: reelRun.meta.indexVersions, note: 'retrieval models are those of the saved runs; their meta records only indexVersions' },
    prompts: {},
    dataset: {
      ...h.describeDataset(args.whole, { version: `diverse-run6 cases ${reelRun.meta.casesSha256.slice(0, 12)}`, rows: wholeRun.perCase.length }),
      companion: { path: path.relative(h.REPO_ROOT, path.resolve(args.reel)), sha256: h.sha256(fs.readFileSync(args.reel)) },
      casesSha256: reelRun.meta.casesSha256,
      saved: { reelStartedAt: reelRun.meta.startedAt, wholeStartedAt: wholeRun.meta.startedAt },
    },
  });
  await run.runItems(dev, async (r) => r);
  const status = run.finish(dev.map((r) => r.id));

  const items = run.readItems().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const summary = { status: status.status, devCases: dev.length, devVideos: new Set(dev.map((r) => r.video)).size, heldoutRowsExcluded: all.length - dev.length, ...summarize(items, { boot, seed }) };
  fs.writeFileSync(path.join(run.dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(run.dir);
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { clusterStat, joinCases, summarize, rng };
