#!/usr/bin/env node
'use strict';
/**
 *   jury      the same Judge v2 prompts on several jurors from different model families; reports each juror and the mean.
 *             node eval/judge_v2/compare.cjs jury --jurors claude:claude-haiku-5-5,codex:<model> [--limit 20] [--allow-draft]
 *   pairwise  two builds' answers, both orders, only consistent verdicts count.
 *             node eval/judge_v2/compare.cjs pairwise --a <responses.jsonl> --b <responses.jsonl> [--limit 20]
 * Gemma and Llama models are refused as jurors (they write the answers). A juror that cannot be reached fails the run
 * loudly; it is never replaced or skipped silently.
 */
const fs = require('node:fs');
const path = require('node:path');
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

function makeJuror(spec) {
  const [kind, ...rest] = spec.split(':');
  const model = rest.join(':');
  if (kind === 'claude') return L.makeClaudeJudge({ model, systemPrompt: J.SETTINGS.judge.systemPrompt });
  if (kind === 'codex') return L.makeCodexJudge({ model });
  throw new Error(`unknown juror kind ${kind}; use claude:<model> or codex:<model>`);
}

function datasetOf() { const fp = D.datasetFingerprint(); return { ...harness.describeDataset(path.join(D.DATASET_DIR, 'development.json'), { version: 'v8-development' }), sha256: harness.sha256(fp.development + fp.fixtures) }; }

async function jury(args) {
  const jurors = String(args.jurors).split(',').map(makeJuror);
  for (const j of jurors) { L.assertJurorAllowed(j.model, J.SETTINGS.deniedJurorFamilies); }
  const nuggetDoc = N.loadNuggets({ allowDraft: Boolean(args['allow-draft']) });
  const cases = D.selectCases(D.loadDevCases(), { count: Number(args.limit ?? 20) }).selected;
  const saved = D.loadResponses();
  const run = harness.openRun({ goal: 'judge-v2-jury', resumeDir: args.resume,
    flags: { jurors: jurors.map((j) => j.id), cases: cases.length, nuggets: nuggetDoc.status }, models: Object.fromEntries(jurors.map((j) => [j.id, j.model])),
    prompts: J.promptHashes(), dataset: datasetOf() });
  const planned = cases.flatMap((c) => jurors.map((j) => ({ id: `${j.id}|${c.id}`, c, j })));
  await run.runItems(planned, async ({ c, j }) => {
    const r = await judgeV2Item(j, c, saved.get(c.id), nuggetDoc.cases[c.id].nuggets);
    return { caseId: c.id, juror: j.id, family: j.family, score: r.score, pass: r.pass, rejudged: r.rejudged };
  }, { concurrency: Number(args.concurrency ?? 4) });
  const fin = run.finish(planned.map((p) => p.id));
  const items = run.readItems().map((x) => x.result);
  const per = Object.fromEntries(jurors.map((j) => [j.id, items.filter((i) => i.juror === j.id)]));
  const complete = cases.filter((c) => jurors.every((j) => per[j.id].some((i) => i.caseId === c.id)));
  const score = (j, c) => per[j.id].find((i) => i.caseId === c.id).score;
  const summary = {
    ...fin, families: [...new Set(jurors.map((j) => j.family))], cases: complete.length,
    perJuror: Object.fromEntries(jurors.map((j) => [j.id, S.mean(complete.map((c) => score(j, c)))])),
    juryAverage: S.mean(complete.map((c) => S.mean(jurors.map((j) => score(j, c))))),
    passAgreement: complete.length ? complete.filter((c) => new Set(jurors.map((j) => score(j, c) >= 0.7)).size === 1).length / complete.length : null,
  };
  fs.writeFileSync(path.join(run.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  return { dir: run.dir, ...summary };
}

async function pairwise(args) {
  const model = J.SETTINGS.judge.model;
  const judge = L.makeClaudeJudge({ model, systemPrompt: J.SETTINGS.judge.systemPrompt });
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
module.exports = { jury, pairwise, makeJuror };
