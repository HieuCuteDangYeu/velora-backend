#!/usr/bin/env node
'use strict';
/**
 * Offline experiment `chapter-ceiling`: paired, video-clustered comparison of the
 * saved chapter-question runs 101 and 106-112 (docs/rag-diverse-benchmark-2026-11-19.md,
 * "What caps the chapter score"). No model is called; the judge scores are the
 * ones saved in each run file (claude-haiku-5-5, single sample per answer).
 *
 * Only DEV rows are used (held-out rows are dropped before any statistic). All runs
 * answer the same chapter rows, so every contrast is paired per question; intervals are a
 * cluster bootstrap over VIDEOS. A row with no judge score in either run of a contrast is
 * left out of that contrast (n is reported), never counted as wrong.
 *
 *   node eval/chapter-ceiling/analyze.cjs [--dir .benchmarks] [--resume <run dir>] [--boot 5000] [--seed 20261207]
 */
const fs = require('node:fs');
const path = require('node:path');
const h = require('../lib/run-harness.cjs');
const { selectSplit, assertVideoLevelSplit } = require('../lib/splits.cjs');
const { clusterStat } = require('../retrieval-scope/analyze.cjs');

const GOAL = 'chapter-ceiling';
const BAR = 0.7; // same bar as eval/rag/diverse-e2e-lib.cjs correctRate / summaryCorrectRate
/** Run file -> condition. Answer model and text source are as documented in the benchmark doc table. */
const CONDITIONS = {
  pipeline_llama: { file: 'diverse-e2e-101-big-chapters.json', text: 'full pipeline', answerModel: 'Llama 3.3 70B' },
  whisper_llama_unclipped: { file: 'diverse-e2e-108-whisper-oracle.json', text: 'our Whisper chunks, not clipped to the chapter', answerModel: 'Llama 3.3 70B' },
  whisper_llama: { file: 'diverse-e2e-109-whisper-oracle-clipped.json', text: 'our Whisper chunks, clipped to the chapter', answerModel: 'Llama 3.3 70B' },
  whisper_sonnet: { file: 'diverse-e2e-110-whisper-sonnet.json', text: 'our Whisper chunks, clipped', answerModel: 'Sonnet' },
  whisper_gptoss: { file: 'diverse-e2e-111-oracle-gptoss.json', text: 'our Whisper chunks, clipped', answerModel: 'gpt-oss-120b' },
  whisper_qwen: { file: 'diverse-e2e-112-oracle-qwen.json', text: 'our Whisper chunks, clipped', answerModel: 'Qwen3.8-27B' },
  captions_llama: { file: 'diverse-e2e-107-ceiling-llama.json', text: 'YouTube reference captions (circular: the judge compares against them)', answerModel: 'Llama 3.3 70B' },
  captions_sonnet: { file: 'diverse-e2e-106-ceiling.json', text: 'YouTube reference captions (circular)', answerModel: 'Sonnet' },
};
/** [name, a, b]: the effect reported is a minus b. */
const CONTRASTS = [
  ['pipeline vs plain prompt on the same Whisper text (Llama)', 'pipeline_llama', 'whisper_llama'],
  ['transcript source: reference captions vs our Whisper text (Llama)', 'captions_llama', 'whisper_llama'],
  ['answer model on Whisper text: Sonnet vs Llama', 'whisper_sonnet', 'whisper_llama'],
  ['answer model on Whisper text: gpt-oss-120b vs Llama', 'whisper_gptoss', 'whisper_llama'],
  ['answer model on Whisper text: Qwen3.8-27B vs Llama', 'whisper_qwen', 'whisper_llama'],
  ['clipping the text to the chapter vs not (Llama)', 'whisper_llama', 'whisper_llama_unclipped'],
];
const METRICS = {
  correct: (j) => (typeof j.factualCorrectness === 'number' ? +(j.factualCorrectness >= BAR) : undefined),
  summaryCorrect: (j) => (typeof j.summaryCorrectness === 'number' ? +(j.summaryCorrectness >= BAR) : undefined),
  factual: (j) => (typeof j.factualCorrectness === 'number' ? j.factualCorrectness : undefined),
};

const round = (x) => Math.round(x * 1e4) / 1e4;
const fmt = (s) => ({ n: s.n, videos: s.videos, value: round(s.value), ci95: [round(s.lo), round(s.hi)] });
function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  return a;
}

/** id -> { video, split, scores: { condition: { metric: value|undefined } } } */
function joinRuns(dir) {
  const rows = new Map();
  const files = {};
  for (const [cond, c] of Object.entries(CONDITIONS)) {
    const file = path.join(dir, c.file);
    const buf = fs.readFileSync(file);
    files[cond] = { file: path.relative(h.REPO_ROOT, path.resolve(file)), sha256: h.sha256(buf), judgeModels: new Set() };
    for (const it of JSON.parse(buf).items) {
      if (it.row.type !== 'chapter') continue;
      const r = rows.get(it.id) || { id: it.id, video: it.row.fixtureId, split: it.row.split, scores: {} };
      r.scores[cond] = {};
      if (it.judge && it.judge.model) files[cond].judgeModels.add(it.judge.model);
      for (const [m, f] of Object.entries(METRICS)) r.scores[cond][m] = it.judge ? f(it.judge) : undefined;
      rows.set(it.id, r);
    }
  }
  for (const f of Object.values(files)) f.judgeModels = [...f.judgeModels];
  // Run 101 answered 101 chapter questions, the oracle runs 48. Keep only questions every condition
  // answered, so each condition row is a mean over the same questions.
  const everyCondition = [...rows.values()].filter((r) => Object.keys(CONDITIONS).every((c) => r.scores[c]));
  return { rows: everyCondition, files, droppedNotInAllRuns: rows.size - everyCondition.length };
}

function summarize(items, opts) {
  const rows = items.map((x) => x.result);
  const out = { conditions: {}, contrasts: [] };
  for (const cond of Object.keys(CONDITIONS)) {
    out.conditions[cond] = {};
    for (const m of Object.keys(METRICS)) {
      const have = rows.filter((r) => r.scores[cond] && r.scores[cond][m] !== undefined);
      out.conditions[cond][m] = have.length ? fmt(clusterStat(have, (r) => r.scores[cond][m], opts)) : null;
    }
  }
  for (const [name, a, b] of CONTRASTS) {
    const c = { contrast: name, a, b, metrics: {} };
    for (const m of Object.keys(METRICS)) {
      const have = rows.filter((r) => r.scores[a] && r.scores[b] && r.scores[a][m] !== undefined && r.scores[b][m] !== undefined);
      c.metrics[m] = have.length ? fmt(clusterStat(have, (r) => r.scores[a][m] - r.scores[b][m], opts)) : null;
    }
    out.contrasts.push(c);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.dir || path.join(h.REPO_ROOT, '.benchmarks');
  const boot = Number(args.boot || 5000);
  const seed = Number(args.seed || 20261207);
  const { rows: all, files, droppedNotInAllRuns } = joinRuns(dir);
  assertVideoLevelSplit(all, { videoOf: (r) => r.video });
  const dev = selectSplit(all, 'dev'); // held-out dropped before any statistic

  const run = h.openRun({
    goal: GOAL,
    resumeDir: args.resume,
    flags: { boot, seed, split: 'dev', bar: BAR, source: 'saved-runs', conditions: CONDITIONS },
    models: {
      calledByThisExperiment: 'none',
      judge: [...new Set(Object.values(files).flatMap((f) => f.judgeModels))],
      answerModelsPerCondition: Object.fromEntries(Object.entries(CONDITIONS).map(([k, c]) => [k, c.answerModel])),
      note: 'answer-model labels come from docs/rag-diverse-benchmark-2026-11-19.md; the run files do not record them',
    },
    prompts: {},
    dataset: {
      path: 'eval/rag/datasets/rag-diverse-v1.jsonl (rows as embedded in the run files)',
      sha256: h.sha256(JSON.stringify(Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.sha256])))),
      rows: dev.length,
      version: 'diverse-e2e chapter runs 101,106-112',
      runFiles: files,
    },
  });
  await run.runItems(dev, async (r) => r);
  const status = run.finish(dev.map((r) => r.id));
  const items = run.readItems().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const summary = { status: status.status, devRows: dev.length, devVideos: new Set(dev.map((r) => r.video)).size, heldoutRowsExcluded: all.length - dev.length, rowsNotInEveryRunExcluded: droppedNotInAllRuns, barForCorrect: BAR, ...summarize(items, { boot, seed }) };
  fs.writeFileSync(path.join(run.dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(run.dir);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { summarize, joinRuns, CONDITIONS, CONTRASTS };
