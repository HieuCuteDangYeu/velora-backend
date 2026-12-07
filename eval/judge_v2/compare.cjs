#!/usr/bin/env node
'use strict';
/**
 *   jury      the same Judge v2 prompts on several jurors from different model families; reports each juror and the mean.
 *             node eval/judge_v2/compare.cjs jury --jurors claude:claude-haiku-4-5-20251001,codex:gpt-6-luna[,copilot:gpt-4.1] [--limit 100] [--allow-draft]
 *             [--disable-mcp name,name]  (Copilot MCP servers to switch off for the run)
 *             [--reuse-from <jury run dir>]  (copy finished items of jurors with the same id; same prompts and nuggets only)
 *             [--reuse-noise <noise run dir>]  (the pinned juror's first repeat on the same answers is the same judgement)
 *   pairwise  two builds' answers, both orders, only consistent verdicts count.
 *             node eval/judge_v2/compare.cjs pairwise --a <responses.jsonl> --b <responses.jsonl> [--limit 20]
 * Gemma and Llama models are refused as jurors (they write the answers). A juror that cannot be reached fails the run
 * loudly; it is never replaced or skipped silently.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const harness = require('../lib/run-harness.cjs');
const D = require('./lib/data.cjs');
const L = require('./lib/llm.cjs');
const J = require('./judge.cjs');
const N = require('./nuggets.cjs');
const S = require('./lib/scoring.cjs');
const { judgeV2Item } = require('./noise.cjs');

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i += 1) { if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; else a._.push(argv[i]); }
  return a;
}

function makeJuror(spec, { disabledMcpServers = [] } = {}) {
  const [kind, ...rest] = spec.split(':');
  const model = rest.join(':');
  // Only the pinned model is known to accept temperature 0; another Claude model runs at its default sampling.
  if (kind === 'claude') return model === J.SETTINGS.judge.model ? J.pinnedJudge() : L.makeClaudeJudge({ model, systemPrompt: J.SETTINGS.judge.systemPrompt });
  if (kind === 'codex') return L.makeCodexJudge({ model });
  if (kind === 'copilot') return L.makeCopilotJudge({ model, disabledMcpServers });
  throw new Error(`unknown juror kind ${kind}; use claude:<model>, codex:<model> or copilot:<model>`);
}

function datasetOf() { const fp = D.datasetFingerprint(); return { ...harness.describeDataset(path.join(D.DATASET_DIR, 'development.json'), { version: 'v8-development' }), sha256: harness.sha256(fp.development + fp.fixtures) }; }

const METRICS = ['score', 'faithfulness', 'citationPrecision', 'citationRecall', 'recall'];
const LABELS = { score: 'Combined', faithfulness: 'Claim faithfulness', citationPrecision: 'Citation precision', citationRecall: 'Citation recall', recall: 'Nugget recall' };
// computed in code from the answer's citations and the gold intervals, so no juror can differ on them (judge-v2.4)
const JUDGE_FREE = { goldOverlapShare: 'Cited ranges that overlap gold', bestGoldIou: 'Best-citation IoU with gold' };

/**
 * Each juror's mean and the jury mean per metric. A metric is averaged over the cases where EVERY juror has a number
 * (an answer one juror found no claim in is left out of faithfulness for all), and each metric says how many that is.
 */
function summarizeJury(jurorIds, caseIds, items) {
  const get = new Map(items.map((i) => [`${i.juror}|${i.caseId}`, i]));
  const metrics = {};
  for (const m of METRICS.filter((x) => items.some((i) => x in i))) {
    const ids = caseIds.filter((c) => jurorIds.every((j) => typeof get.get(`${j}|${c}`)?.[m] === 'number'));
    const perJuror = Object.fromEntries(jurorIds.map((j) => [j, ids.length ? S.mean(ids.map((c) => get.get(`${j}|${c}`)[m])) : null]));
    metrics[m] = { cases: ids.length, perJuror, jury: ids.length ? S.mean(Object.values(perJuror)) : null };
  }
  const passes = (c) => jurorIds.map((j) => get.get(`${j}|${c}`).pass);
  const judgeFree = {};
  for (const m of Object.keys(JUDGE_FREE).filter((x) => items.some((i) => x in i))) {
    const values = caseIds.map((c) => get.get(`${jurorIds[0]}|${c}`)[m]).filter((v) => typeof v === 'number');
    judgeFree[m] = { cases: values.length, mean: values.length ? S.mean(values) : null };
  }
  return {
    metrics, judgeFree,
    passRate: Object.fromEntries(jurorIds.map((j) => [j, caseIds.length ? caseIds.filter((c) => get.get(`${j}|${c}`).pass).length / caseIds.length : null])),
    passAgreement: caseIds.length ? caseIds.filter((c) => new Set(passes(c)).size === 1).length / caseIds.length : null,
    rejudged: Object.fromEntries(jurorIds.map((j) => [j, caseIds.filter((c) => get.get(`${j}|${c}`).rejudged).length])),
  };
}

function juryMarkdown(s) {
  const ids = Object.keys(s.passRate);
  const f = (x) => (typeof x === 'number' ? x.toFixed(3) : '');
  const lines = [`| Metric | Cases | ${ids.join(' | ')} | Jury average |`, `|---|---|${ids.map(() => '---|').join('')}---|`];
  for (const m of Object.keys(s.metrics)) lines.push(`| ${LABELS[m]} | ${s.metrics[m].cases} | ${ids.map((j) => f(s.metrics[m].perJuror[j])).join(' | ')} | ${f(s.metrics[m].jury)} |`);
  lines.push(`| Pass rate (0.7) | ${s.cases} | ${ids.map((j) => f(s.passRate[j])).join(' | ')} | |`);
  if (Object.keys(s.judgeFree ?? {}).length) {
    lines.push('', 'Computed in code, not judged:', '', '| Metric | Cases | Mean |', '|---|---|---|');
    for (const [m, v] of Object.entries(s.judgeFree)) lines.push(`| ${JUDGE_FREE[m]} | ${v.cases} | ${f(v.mean)} |`);
  }
  lines.push('', `Jurors agree on pass/fail for ${f(s.passAgreement)} of cases. Families: ${s.families.join(', ')}.`);
  return `${lines.join('\n')}\n`;
}

/** Cohen's kappa from eval/stats (one implementation for every report). */
function cohenKappa(a, b) {
  const code = 'import json,sys\nfrom velora_stats import cohen_kappa\nd=json.load(sys.stdin)\nprint(json.dumps(cohen_kappa(d["a"],d["b"])))';
  return JSON.parse(execFileSync('python3', ['-c', code], { cwd: path.join(harness.REPO_ROOT, 'eval', 'stats'), input: JSON.stringify({ a, b }), encoding: 'utf8' }));
}

/** Item-level agreement of every pair of jurors: agreement of the two means says nothing about this. */
function agreement(jurorIds, caseIds, items, kappa = cohenKappa) {
  const get = new Map(items.map((i) => [`${i.juror}|${i.caseId}`, i]));
  const pairs = jurorIds.flatMap((a, i) => jurorIds.slice(i + 1).map((b) => [a, b]));
  return pairs.map(([a, b]) => {
    const both = (m) => caseIds.map((c) => [get.get(`${a}|${c}`)?.[m], get.get(`${b}|${c}`)?.[m]]).filter((p) => p.every((v) => typeof v === 'number'));
    const absDiff = Object.fromEntries(['score', 'faithfulness', 'recall'].map((m) => { const p = both(m); return [m, { cases: p.length, meanAbsDiff: p.length ? S.mean(p.map(([x, y]) => Math.abs(x - y))) : null }]; }));
    const passes = (j) => caseIds.map((c) => get.get(`${j}|${c}`).pass);
    return { jurors: [a, b], cases: caseIds.length, absDiff,
      exactScoreAgreement: both('score').filter(([x, y]) => Math.abs(x - y) < 1e-12).length,
      passAgreement: caseIds.filter((c) => get.get(`${a}|${c}`).pass === get.get(`${b}|${c}`).pass).length,
      kappa: caseIds.length ? kappa(passes(a), passes(b)) : null };
  });
}

function agreementMarkdown(rows) {
  const f = (x) => (typeof x === 'number' ? x.toFixed(3) : 'undefined');
  const lines = ['', 'Item-level agreement (similar means above do not mean the jurors agree on items):', ''];
  for (const r of rows) {
    lines.push(`- ${r.jurors.join(' vs ')}, ${r.cases} cases: per-item mean abs. difference combined ${f(r.absDiff.score.meanAbsDiff)}, claim faithfulness ${f(r.absDiff.faithfulness.meanAbsDiff)} (${r.absDiff.faithfulness.cases}), nugget recall ${f(r.absDiff.recall.meanAbsDiff)};`
      + ` identical combined score on ${r.exactScoreAgreement} of ${r.cases}; same pass/fail on ${r.passAgreement} of ${r.cases}; Cohen's kappa on pass/fail ${f(r.kappa?.kappa)}.`);
  }
  return `${lines.join('\n')}\n`;
}

/** What is and is not pinned for each juror, for the manifest. */
function jurorSettings(j) {
  const pinned = j.id === `claude:${J.SETTINGS.judge.model}`;
  return { family: j.family, effort: j.effort ?? null,
    temperature: pinned ? '0, enforced' : 'cannot be set or verified', modelVersionVerified: pinned };
}

/** Items may be reused only when what the juror was shown is the same. */
function assertSameInputs(from, to) {
  for (const [name, a, b] of [['prompts', from.prompts, to.prompts], ['dataset', from.dataset.sha256, to.dataset.sha256], ['nuggets', from.flags.nuggets, to.flags.nuggets]]) {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`cannot reuse jury items: ${name} differ`);
  }
}

/** One jury item from one Judge v2 result (the borderline samples are averaged). */
function juryItem(caseId, juror, family, r) {
  const of = (k) => { const v = r.samples.map((s) => s[k]).filter((x) => typeof x === 'number'); return v.length ? S.mean(v) : null; };
  const citations = r.citationMetrics
    ? { goldOverlapShare: r.citationMetrics.goldOverlapShare, bestGoldIou: r.citationMetrics.bestGoldIou }
    : { citationPrecision: of('citationPrecision'), citationRecall: of('citationRecall') };
  return { caseId, juror, family, score: r.score, pass: r.pass, rejudged: r.rejudged, faithfulness: of('faithfulness'), recall: of('recall'), ...citations };
}

/**
 * A noise run's `v2|fixed|<case>|1` is the pinned judge on the saved answer with the borderline rule: exactly what the
 * jury would ask again. Reused only when model, prompts, dataset and nuggets are the same.
 */
function assertNoiseReusable(noise, jury, { model, nuggetHash }) {
  const checks = [['judge model', noise.models.judge, model], ['dataset', noise.dataset.sha256, jury.dataset.sha256], ['nuggets', noise.flags.nuggets?.hash, nuggetHash],
    ...Object.entries(jury.prompts).map(([file, hash]) => [file, noise.prompts[file], hash])];
  for (const [name, a, b] of checks) if (a !== b) throw new Error(`cannot reuse noise results: ${name} differs`);
}

async function jury(args) {
  const disabledMcpServers = args['disable-mcp'] ? String(args['disable-mcp']).split(',') : [];
  const jurors = String(args.jurors).split(',').map((s) => makeJuror(s, { disabledMcpServers }));
  for (const j of jurors) { L.assertJurorAllowed(j.model, J.SETTINGS.deniedJurorFamilies); }
  const nuggetDoc = N.loadNuggets({ allowDraft: Boolean(args['allow-draft']) });
  const cases = D.selectCases(D.loadDevCases(), { count: Number(args.limit ?? 20) }).selected;
  const saved = D.loadResponses();
  const run = harness.openRun({ goal: 'judge-v2-jury', resumeDir: args.resume,
    flags: { judgeVersion: J.SETTINGS.version, jurors: jurors.map((j) => j.id), jurorSettings: Object.fromEntries(jurors.map((j) => [j.id, jurorSettings(j)])), cases: cases.length,
      nuggets: { status: nuggetDoc.status, hash: harness.sha256(JSON.stringify(nuggetDoc.cases)).slice(0, 16) }, ...(args['reuse-from'] ? { reusedFrom: path.basename(String(args['reuse-from'])) } : {}), ...(args['reuse-noise'] ? { pinnedJurorFromNoiseRun: path.basename(String(args['reuse-noise'])) } : {}) }, models: Object.fromEntries(jurors.map((j) => [j.id, j.model])),
    prompts: J.promptHashes(), dataset: datasetOf() });
  const planned = cases.flatMap((c) => jurors.map((j) => ({ id: `${j.id}|${c.id}`, c, j })));
  if (args['reuse-noise']) {
    const from = path.resolve(String(args['reuse-noise']));
    const pinned = jurors.find((j) => j.model === J.SETTINGS.judge.model);
    if (!pinned) throw new Error('--reuse-noise needs the pinned Claude juror');
    assertNoiseReusable(JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8')), run.manifest,
      { model: pinned.model, nuggetHash: harness.sha256(JSON.stringify(nuggetDoc.cases)).slice(0, 16) });
    for (const c of cases) {
      const file = path.join(from, 'items', `${harness.itemKey(`v2|fixed|${c.id}|1`)}.json`);
      const id = `${pinned.id}|${c.id}`;
      if (!run.isDone(id) && fs.existsSync(file)) run.saveItem(id, juryItem(c.id, pinned.id, pinned.family, JSON.parse(fs.readFileSync(file, 'utf8')).result));
    }
  }
  if (args['reuse-from']) {
    const from = path.resolve(String(args['reuse-from']));
    assertSameInputs(JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8')), run.manifest);
    for (const p of planned) {
      const file = path.join(from, 'items', `${harness.itemKey(p.id)}.json`);
      if (!run.isDone(p.id) && fs.existsSync(file)) fs.copyFileSync(file, path.join(run.dir, 'items', path.basename(file)));
    }
  }
  await run.runItems(planned, async ({ id, c, j }) => {
    let r;
    try { r = await judgeV2Item(j, c, saved.get(c.id), nuggetDoc.cases[c.id].nuggets); } catch (error) {
      if (!error.quota) throw error;
      // a spent usage limit does not come back on retry: stop and resume later instead of logging every case as failed
      run.recordError(id, error);
      console.error(`stopping: ${error.message}\nresume with --resume ${path.relative(harness.REPO_ROOT, run.dir)}`);
      run.finish(planned.map((p) => p.id));
      process.exit(3);
    }
    return juryItem(c.id, j.id, j.family, r);
  }, { concurrency: Number(args.concurrency ?? 4) });
  const fin = run.finish(planned.map((p) => p.id));
  const items = run.readItems().map((x) => x.result);
  const per = Object.fromEntries(jurors.map((j) => [j.id, items.filter((i) => i.juror === j.id)]));
  const complete = cases.filter((c) => jurors.every((j) => per[j.id].some((i) => i.caseId === c.id)));
  const report = summarizeJury(jurors.map((j) => j.id), complete.map((c) => c.id), items);
  const pairs = agreement(jurors.map((j) => j.id), complete.map((c) => c.id), items);
  const summary = { ...fin, missingIds: undefined, families: [...new Set(jurors.map((j) => j.family))], cases: complete.length, ...report, agreement: pairs };
  fs.writeFileSync(path.join(run.dir, 'table.md'), juryMarkdown(summary) + agreementMarkdown(pairs));
  fs.writeFileSync(path.join(run.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  return { dir: run.dir, ...summary };
}

async function pairwise(args) {
  const model = J.SETTINGS.judge.model;
  const judge = J.pinnedJudge();
  const a = D.loadResponses(path.resolve(args.a));
  const b = D.loadResponses(path.resolve(args.b));
  const cases = D.selectCases(D.loadDevCases(), { count: Number(args.limit ?? 20) }).selected.filter((c) => a.has(c.id) && b.has(c.id));
  const run = harness.openRun({ goal: 'judge-v2-pairwise', resumeDir: args.resume,
    flags: { a: path.relative(harness.REPO_ROOT, path.resolve(args.a)), b: path.relative(harness.REPO_ROOT, path.resolve(args.b)), cases: cases.length }, models: { judge: model },
    prompts: J.promptHashes(), dataset: datasetOf() });
  await run.runItems(cases, async (c) => {
    const r = await J.judgePairwise(judge, { question: c.question, goldWindow: D.goldWindow(c.fixture, c.relevantEvidenceIds), reference: c.referenceAnswer, answerA: a.get(c.id).answer, answerB: b.get(c.id).answer });
    return { caseId: c.id, answerType: c.answerType, ...r };
  }, { concurrency: Number(args.concurrency ?? 4) });
  const fin = run.finish(cases.map((c) => c.id));
  const summary = { ...fin, ...S.pairwiseSummary(run.readItems().map((x) => x.result)) };
  fs.writeFileSync(path.join(run.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  return { dir: run.dir, ...summary };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const go = { jury: () => { if (!args.jurors) throw new Error('--jurors is required'); return jury(args); }, pairwise: () => { if (!args.a || !args.b) throw new Error('--a and --b are required'); return pairwise(args); } }[cmd];
  if (!go) { console.error('usage: compare.cjs jury|pairwise ...'); process.exit(2); }
  Promise.resolve().then(go).then((r) => console.log(JSON.stringify(r, null, 2))).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { agreement, agreementMarkdown, cohenKappa, jurorSettings, juryItem, assertNoiseReusable, jury, pairwise, makeJuror, summarizeJury, juryMarkdown, assertSameInputs };
