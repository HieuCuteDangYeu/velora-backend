#!/usr/bin/env node
'use strict';
/**
 * Noise decomposition on 100 dev cases.
 *   judge noise       the saved replay answers (one fixed set) judged 5 times by the old judge and by Judge v2
 *   generation noise  answers regenerated 3 times (gen.cjs), each judged once by both judges
 * Usage: node eval/judge_v2/noise.cjs [--gen <gen run dir> --gen-condition t0.7] [--judge-reps 5] [--allow-draft]
 *        [--reuse-old <earlier noise run dir>] [--concurrency 6] [--resume <dir>] [--limit N] [--old-control]
 * --old-control adds the old judge's prompts on Judge v2's model (fixed answers only), to separate method from model.
 * --judge-reps 0 judges only the regenerated answers. Those are judged once each (no borderline re-judging).
 * --reuse-old copies the old judge's finished items from an earlier run (same old prompts, model and answers).
 * Output: eval/results/judge-v2-noise/<timestamp>/ (manifest.json, items/); then run noise_report.cjs on that folder.
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const D = require('./lib/data.cjs');
const L = require('./lib/llm.cjs');
const J = require('./judge.cjs');
const N = require('./nuggets.cjs');
const S = require('./lib/scoring.cjs');
const { oldJudgeOnce } = require('./lib/old-judge.cjs');

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; }
  return a;
}

/** One Judge v2 judgement of an answer: claims + nuggets, then the borderline rule on the combined score. */
async function judgeV2Item(judge, c, response, nuggets, { borderline = true } = {}) {
  const ranges = D.citedRanges(c.fixture, response.citations);
  const gold = D.goldWindow(c.fixture, c.relevantEvidenceIds);
  const sample = async () => {
    const [cl, ng] = await Promise.all([
      J.judgeClaims(judge, { question: c.question, answer: response.answer, ranges }),
      J.judgeNuggets(judge, { question: c.question, answer: response.answer, goldWindow: gold, nuggets }),
    ]);
    const parts = [cl.faithfulness, ng.recall].filter((x) => typeof x === 'number');
    return { score: S.mean(parts), faithfulness: cl.faithfulness,
      ...(J.judgedCitations() ? { citationPrecision: cl.citationPrecision, citationRecall: cl.citationRecall, inconsistentClaims: cl.inconsistent } : {}),
      recall: ng.recall, vitalRecall: ng.vitalRecall, claims: cl.claims, supported: cl.supported,
      nuggetCounts: { present: ng.present, partial: ng.partial, absent: ng.absent },
      claimList: cl.claims_list, nuggetList: ng.verdicts };
  };
  const out = await J.withBorderline(sample, borderline ? J.SETTINGS.scoring : { ...J.SETTINGS.scoring, borderlineBand: -1 });
  const citationMetrics = J.judgedCitations() ? {} : { citationMetrics: S.goldCitationMetrics(response.citations, D.goldIntervals(c.fixture, c.relevantEvidenceIds)) };
  return { score: out.score, pass: out.pass, rejudged: out.rejudged, samples: out.samples, ...citationMetrics };
}

const kindsFor = (label, control) => (control && label === 'fixed' ? ['old', 'v2', 'oldctl'] : ['old', 'v2']);

function loadGenAnswers(dir) {
  const run = { dir, items: fs.readdirSync(path.join(dir, 'items')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, 'items', f), 'utf8'))) };
  return run.items.map((x) => ({ key: x.id, ...x.result }));
}

async function main(argv) {
  const args = parseArgs(argv);
  const reps = Number(args['judge-reps'] ?? 5);
  const model = J.SETTINGS.judge.model;
  const nuggetDoc = N.loadNuggets({ allowDraft: Boolean(args['allow-draft']) });
  const cases = D.selectCases(D.loadDevCases(), { count: Number(args.limit ?? 100) }).selected;
  for (const c of cases) if (!nuggetDoc.cases[c.id]) throw new Error(`no nuggets for ${c.id}`);
  const saved = D.loadResponses();
  const genCondition = args['gen-condition'] ? String(args['gen-condition']) : null;
  const gen = (args.gen ? loadGenAnswers(path.resolve(args.gen)) : []).filter((g) => !genCondition || g.condition === genCondition);
  const byCase = new Map(cases.map((c) => [c.id, c]));
  const targets = [];
  for (const c of cases) for (let r = 1; r <= reps; r += 1) targets.push({ label: 'fixed', rep: r, c, response: saved.get(c.id) });
  for (const g of gen) if (byCase.has(g.caseId)) targets.push({ label: `gen:${g.key.split('|').slice(0, 2).join(':')}`, rep: 1, c: byCase.get(g.caseId), response: { answer: g.answer, citations: g.citations } });
  const control = Boolean(args['old-control']);
  const planned = targets.flatMap((t) => kindsFor(t.label, control).map((kind) => ({ id: `${kind}|${t.label}|${t.c.id}|${t.rep}`, kind, ...t })));

  const fp = D.datasetFingerprint();
  const run = harness.openRun({
    goal: 'judge-v2-noise', resumeDir: args.resume,
    flags: { judgeReps: reps, cases: cases.length, genRun: args.gen ? path.basename(path.resolve(args.gen)) : null, genCondition, genAnswers: gen.length,
      reusedOldFrom: args['reuse-old'] ? path.basename(path.resolve(String(args['reuse-old']))) : null, judgeVersion: J.SETTINGS.version, v2SystemPrompt: J.SETTINGS.judge.systemPrompt,
      fixedAnswers: 'saved replay answers cohort-v8-candidate', nuggets: { status: nuggetDoc.status, hash: harness.sha256(JSON.stringify(nuggetDoc.cases)).slice(0, 16) },
      borderline: { passThreshold: J.SETTINGS.scoring.passThreshold, band: J.SETTINGS.scoring.borderlineBand, extra: J.SETTINGS.scoring.extraSamples },
      temperature: J.SETTINGS.judge.temperature },
    models: { judge: model, oldJudge: J.SETTINGS.oldJudge.model, ...(control ? { oldPromptsControl: model } : {}), generator: gen.length ? 'see the generation run manifest' : null },
    prompts: { ...J.promptHashes(), 'scripts/ops/rag-judge-prompts.cjs': harness.sha256(fs.readFileSync(path.join(harness.REPO_ROOT, 'scripts/ops/rag-judge-prompts.cjs'))).slice(0, 16) },
    dataset: { ...harness.describeDataset(path.join(D.DATASET_DIR, 'development.json'), { version: 'v8-development' }), sha256: harness.sha256(fp.development + fp.fixtures) },
  });
  // The old judge keeps its original transport (default CLI system prompt); Judge v2 uses its own short one.
  const oldJudge = L.makeClaudeJudge({ model: J.SETTINGS.oldJudge.model });
  const v2Judge = J.pinnedJudge();
  // The control keeps the old judge's transport (default system prompt and sampling) and changes only the model.
  const controlJudge = control ? L.makeClaudeJudge({ model }) : null;
  if (args['reuse-old']) {
    let copied = 0;
    for (const p of planned.filter((x) => x.kind === 'old')) {
      const from = path.join(path.resolve(String(args['reuse-old'])), 'items', `${harness.itemKey(p.id)}.json`);
      if (!run.isDone(p.id) && fs.existsSync(from)) { fs.copyFileSync(from, path.join(run.dir, 'items', path.basename(from))); copied += 1; }
    }
    console.error(`reused ${copied} old-judge items`);
  }
  const stats = await run.runItems(planned, async (p) => {
    const t0 = Date.now();
    let result;
    try {
      result = p.kind !== 'v2' ? await oldJudgeOnce(p.kind === 'old' ? oldJudge : controlJudge, p.c, p.response)
        : await judgeV2Item(v2Judge, p.c, p.response, nuggetDoc.cases[p.c.id].nuggets, { borderline: p.label === 'fixed' });
    } catch (error) {
      if (!error.quota) throw error;
      run.recordError(p.id, error);
      console.error(`\nstopping: ${error.message}`);
      console.error(JSON.stringify({ dir: run.dir, ...run.finish(planned.map((x) => x.id)), missingIds: undefined }));
      process.exit(3);
    }
    return { kind: p.kind, label: p.label, rep: p.rep, caseId: p.c.id, answerType: p.c.answerType, ms: Date.now() - t0, ...result };
  }, { concurrency: Number(args.concurrency ?? 6), onProgress: ({ finished, todo }) => process.stderr.write(`\r${finished}/${todo}`) });
  process.stderr.write('\n');
  console.log(JSON.stringify({ dir: run.dir, ...run.finish(planned.map((p) => p.id)), ...stats }, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { judgeV2Item, loadGenAnswers, kindsFor };
