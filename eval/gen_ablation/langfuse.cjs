#!/usr/bin/env node
'use strict';
/**
 * Langfuse side of the generation ablation.
 *   node eval/gen_ablation/langfuse.cjs link    --gen <gen run> --score <score run> [--apply]
 *       one experiment (dataset run) per configuration, named <config>__<git-short-sha>, with every flag in its metadata; each
 *       answered item is linked to its trace; Judge v2.4 scores are attached to those traces.
 *   node eval/gen_ablation/langfuse.cjs latency --gen <gen run> --out <file>
 *       per-step durations read back from the traces' observations.
 * Needs LANGFUSE_BASE_URL (the API tunnel), LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY in the environment. Only ids, flags and
 * numbers are sent: no question, answer or transcript text. Dry run unless --apply.
 */
const fs = require('node:fs');
const path = require('node:path');
const { httpRequest, push } = require('../judge_v2/push_langfuse.cjs');
const { sha256 } = require('../lib/run-harness.cjs');

// Item ids are project-wide in Langfuse and the older benchmark datasets already use the bare case ids.
const itemId = (caseId) => `gen-ablation-v8:${caseId}`;
const DATASET = 'velora-gen-ablation-heldout-v8';
// existing Judge v2.4 score configs are reused; names for the new metrics are new configs
const SCORE_NAMES = { combined: 'judge_v2_4_combined', faithfulness: 'judge_v2_4_claim_faithfulness', nuggetRecall: 'judge_v2_4_nugget_recall', goldOverlapShare: 'citation_gold_overlap_share_v2_4', bestGoldIou: 'citation_best_gold_iou_v2_4',
  pass: 'gen_ablation_pass_at_0_7', abstained: 'gen_ablation_abstained' };

const readItems = (d) => fs.readdirSync(path.join(d, 'items')).map((f) => JSON.parse(fs.readFileSync(path.join(d, 'items', f), 'utf8')).result);
const parse = (argv) => { const a = { _: [] }; for (let i = 0; i < argv.length; i += 1) { if (!argv[i].startsWith('--')) a._.push(argv[i]); else { const n = argv[i + 1]; if (n && !n.startsWith('--')) { a[argv[i].slice(2)] = n; i += 1; } else a[argv[i].slice(2)] = true; } } return a; };

/** `configs`: only these configurations (a comma list). Experiments are named after the commit that generated each config's answers. */
function plan(genDir, scoreDir, configs = null) {
  const manifest = JSON.parse(fs.readFileSync(path.join(genDir, 'manifest.json'), 'utf8'));
  const shaOf = (config) => (manifest.generationRuns?.[config]?.commit ?? manifest.git.commit).slice(0, 8);
  const sha = manifest.git.commit.slice(0, 8);
  const gen = readItems(genDir).filter((i) => i.status === 'ok' && i.trace?.langfuseTraceId && !String(i.trace.langfuseTraceId).startsWith('local-fixture') && (!configs || configs.includes(i.config)));
  const scored = new Map(readItems(scoreDir).map((r) => [`${r.config}|${r.caseId}`, r]));
  const runs = {};
  const scores = [];
  for (const i of gen) {
    const runName = `${i.config}__${shaOf(i.config)}`;
    (runs[runName] ??= { config: i.config, items: [] }).items.push({ caseId: i.caseId, traceId: i.trace.langfuseTraceId });
    const s = scored.get(`${i.config}|${i.caseId}`);
    if (!s) continue;
    const add = (key, value) => {
      if (typeof value !== 'number' && typeof value !== 'boolean') return;
      const name = SCORE_NAMES[key];
      scores.push({ id: sha256([runName, i.caseId, name].join('|')).slice(0, 32), traceId: i.trace.langfuseTraceId, name, value: Number(value), dataType: 'NUMERIC',
        metadata: { caseId: i.caseId, run: runName, config: i.config, judge: 'judge-v2.4', juror: 'claude-haiku-4-5-20251001' } });
    };
    add('abstained', s.abstained);
    if (s.judgedType) { add('combined', s.combined); add('faithfulness', s.faithfulness); add('nuggetRecall', s.nuggetRecall); add('pass', s.pass ?? undefined); add('goldOverlapShare', s.citation?.goldOverlapShare); add('bestGoldIou', s.citation?.bestGoldIou); }
  }
  return { manifest, sha, runs, scores };
}

async function link(args) {
  const genDir = path.resolve(args.gen); const scoreDir = path.resolve(args.score);
  const { manifest, sha, runs, scores } = plan(genDir, scoreDir, args.configs ? String(args.configs).split(',') : null);
  const summary = { dataset: DATASET, experiments: Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, v.items.length])), scores: scores.length };
  if (!args.apply) return console.log(JSON.stringify({ dryRun: true, ...summary }, null, 2));
  const request = httpRequest();
  // --scores-only: experiments and run items already exist (their scores are being corrected); --no-dataset-items: the 160 dataset items exist
  if (!args['scores-only']) {
    if (!args['no-dataset-items']) {
      await request('POST', '/api/public/datasets', { name: DATASET, description: 'v8 held-out cases (160) for the generation ablation; ids and metadata only', metadata: { datasetSha256: manifest.dataset.sha256 } });
      const cases = new Map(readItems(genDir).map((i) => [i.caseId, i]));
      for (const id of cases.keys()) {
        const i = cases.get(id);
        await request('POST', '/api/public/dataset-items', { datasetName: DATASET, id: itemId(id), input: { caseId: id }, metadata: { bucket: i.bucket, answerType: i.answerType } });
      }
    }
    for (const [runName, run] of Object.entries(runs)) {
      const flags = manifest.flags.configs[run.config];
      for (const it of run.items) {
        await request('POST', '/api/public/dataset-run-items', { runName, runDescription: `generation ablation, config ${run.config}`, datasetItemId: itemId(it.caseId), traceId: it.traceId,
          metadata: { config: run.config, overrides: flags, defaults: manifest.flags.defaults, gitCommit: manifest.generationRuns?.[run.config]?.commit ?? manifest.git.commit, freezeTag: manifest.flags.freezeTag, judge: 'judge-v2.4', models: manifest.models } });
      }
    }
  }
  const pushed = await push(scores, request);
  fs.writeFileSync(path.join(genDir, 'langfuse-link.json'), `${JSON.stringify({ ...summary, ...pushed, linkedAt: new Date().toISOString() }, null, 2)}\n`);
  console.log(JSON.stringify({ ...summary, ...pushed }, null, 2));
}

async function latency(args) {
  const genDir = path.resolve(args.gen);
  const request = httpRequest();
  const out = {};
  const only = args.configs ? String(args.configs).split(',') : null;
  const gen = readItems(genDir).filter((i) => i.status === 'ok' && i.trace?.langfuseTraceId && (!only || only.includes(i.config)));
  let missing = 0;
  for (const i of gen) {
    const res = await request('GET', `/api/public/v2/observations?traceId=${i.trace.langfuseTraceId}&limit=200&fields=core,basic,time`);
    const obs = res.data ?? [];
    if (!obs.length) { missing += 1; continue; }
    const perStep = {};
    for (const o of obs) {
      if (!/^(rag|llm)\./.test(o.name) || typeof o.latency !== 'number' && Number.isNaN(Number(o.latency))) continue;
      perStep[o.name] = (perStep[o.name] ?? 0) + Number(o.latency) * 1000;
    }
    const cfg = (out[i.config] ??= {});
    for (const [k, v] of Object.entries(perStep)) (cfg[k] ??= []).push(v);
  }
  fs.writeFileSync(path.resolve(args.out), JSON.stringify(out));
  console.log(JSON.stringify({ tracesRead: gen.length - missing, tracesWithoutObservations: missing }));
}

if (require.main === module) {
  const args = parse(process.argv.slice(2));
  const fn = { link, latency }[args._[0]];
  if (!fn) { console.error('usage: langfuse.cjs link|latency ...'); process.exit(1); }
  fn(args).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { plan, SCORE_NAMES, DATASET };
