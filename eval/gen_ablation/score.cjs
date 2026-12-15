#!/usr/bin/env node
'use strict';
/**
 * Judge v2.4 scoring of the generation-ablation answers (Claude juror only: claude-haiku-4-5-20251001, temperature 0).
 *   node eval/gen_ablation/score.cjs --gen <generation run dir> [--goal <folder under eval/results, default gen_ablation_judge>] [--resume <score run dir>] [--limit N]
 * Without --nuggets there are no nuggets, so nugget recall is not computed and the combined score is claim faithfulness.
 * With --nuggets heldout-68 (the owner-reviewed, frozen set) each judged answer also gets nugget recall, and the combined score is
 * mean(claim faithfulness, nugget recall) with the borderline rule on that mean, as on the development set.
 * --reuse <score run dir> takes the records of a finished faithfulness run instead of judging them again (never for naive_rag, whose
 * answers were regenerated), and in --nuggets mode uses an unsampled faithfulness value as the first sample of the combined score.
 * What is judged: answers to the five content answer types (they have reference evidence to cite against). For every other
 * answer type the claims judge has nothing to check, so only the code-computed fields (abstention) exist.
 * Exit 3 means the Claude usage limit is spent; resume with --resume.
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const J = require('../judge_v2/judge.cjs');
const S = require('../judge_v2/lib/scoring.cjs');
const D = require('../judge_v2/lib/data.cjs');
const Lib = require('./lib.cjs');

/** Judged types: the content answer types of eval/judge_v2 (a reference answer and evidence to check claims against). */
const JUDGED_TYPES = D.CONTENT_TYPES;

/**
 * Abstained: the sufficiency step recommended refusing for lack of context, or the workflow ended with no usable context.
 * Fixed from the saved DEVELOPMENT responses (eval notes in README), before any held-out answer was looked at.
 * `degraded`: a fallback answer after a verifier, citation or provider failure (not an abstention).
 */
function abstention(trace = {}) {
  const abstained = trace.recommendedAction === 'REFUSE_NO_CONTEXT' || trace.finalFailureSource === 'NO_CONTEXT';
  const degraded = !abstained && trace.finalizationMode === 'FAILURE_FALLBACK';
  return { abstained, degraded };
}

/** A question that states the time range itself ("at 2:15", "between 30 and 45 seconds", "first minute"): range IoU is trivial there. */
const NAMES_TIME_RANGE = /\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|min|mins|minute|minutes)\b|\b(?:first|last)\s+(?:\w+\s+)?(?:second|seconds|minute|minutes)\b|\btimestamp\b/i;
const namesTimeRange = (question) => NAMES_TIME_RANGE.test(String(question));

/** One item's record from the judge-free fields and (for judged answers) the faithfulness result. */
function recordOf(c, item, faith) {
  const { abstained, degraded } = abstention(item.trace);
  const judgedType = JUDGED_TYPES.includes(c.answerType) && Boolean(c.referenceAnswer);
  const base = { config: item.config, caseId: c.id, answerType: c.answerType, bucket: c.bucket, abstained, degraded, judgedType,
    namesTimeRange: namesTimeRange(c.question), cluster: /^reel:([0-9a-f-]{36})/.exec(c.relevantEvidenceIds?.[0] ?? '')?.[1] ?? c.id, latencyMs: item.trace?.latencyMs ?? null, citations: (item.citations ?? []).length };
  if (!judgedType) return base;
  const citation = S.goldCitationMetrics(item.citations ?? [], D.goldIntervals(c.fixture, c.relevantEvidenceIds));
  const out = { ...base, citation: { goldOverlapShare: citation.goldOverlapShare, bestGoldIou: citation.bestGoldIou, timedCitations: citation.timedCitations, goldIntervals: citation.goldIntervals, pointGoldIntervals: citation.pointGoldIntervals } };
  if (abstained) return { ...out, faithfulness: null, combined: 0, pass: false, scoredAs: 'abstained on an answerable question: 0' };
  if (!faith) return { ...out, faithfulness: null, combined: null, pass: null, scoredAs: 'not judged' };
  const values = faith.samples.map((s) => s.faithfulness).filter((x) => typeof x === 'number');
  if (!values.length) return { ...out, faithfulness: null, combined: null, pass: null, claims: 0, scoredAs: 'no claims to check' };
  const faithfulness = S.mean(values);
  return { ...out, faithfulness, combined: faithfulness, pass: faith.pass, rejudged: faith.rejudged, claims: S.mean(faith.samples.map((s) => s.claims)), scoredAs: 'claim faithfulness' };
}

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** Claim faithfulness and nugget recall per sample, borderline rule on their mean (as eval/judge_v2/noise.cjs does). */
async function judgeCombined(judge, c, item, nuggets, cachedFaith) {
  const ranges = D.citedRanges(c.fixture, item.citations ?? []);
  const gold = D.goldWindow(c.fixture, c.relevantEvidenceIds);
  let first = true;
  const sample = async () => {
    const useCache = first && cachedFaith;
    first = false;
    const claims = useCache ? Promise.resolve(cachedFaith)
      : J.judgeClaims(judge, { question: c.question, answer: item.answer, ranges }).then((r) => ({ faithfulness: r.faithfulness, claims: r.claims }));
    const [cl, ng] = await Promise.all([claims, J.judgeNuggets(judge, { question: c.question, answer: item.answer, goldWindow: gold, nuggets })]);
    const parts = [cl.faithfulness, ng.recall].filter(isNum);
    return { score: S.mean(parts), faithfulness: cl.faithfulness, claims: cl.claims, recall: ng.recall, vitalRecall: ng.vitalRecall, nuggetCounts: { present: ng.present, partial: ng.partial, absent: ng.absent } };
  };
  return J.withBorderline(sample);
}

/** The record of a judged answer in nugget mode; an abstention on an answerable question scores 0 on every part. */
function recordWithNuggets(c, item, res) {
  const base = recordOf(c, item, null);
  if (!base.judgedType) return base;
  if (base.abstained) return { ...base, faithfulness: null, nuggetRecall: 0, vitalRecall: 0, combined: 0, pass: false, scoredAs: 'abstained on an answerable question: 0' };
  if (!res) return { ...base, faithfulness: null, nuggetRecall: null, combined: null, pass: null, scoredAs: 'not judged' };
  const mean = (key) => { const v = res.samples.map((x) => x[key]).filter(isNum); return v.length ? S.mean(v) : null; };
  return { ...base, faithfulness: mean('faithfulness'), nuggetRecall: mean('recall'), vitalRecall: mean('vitalRecall'), combined: res.score, pass: res.pass, rejudged: res.rejudged,
    claims: mean('claims'), nuggetCounts: res.samples[0].nuggetCounts, scoredAs: 'mean(claim faithfulness, nugget recall)' };
}

async function judgeFaithfulness(judge, c, item) {
  const ranges = D.citedRanges(c.fixture, item.citations ?? []);
  return J.withBorderline(async () => {
    const r = await J.judgeClaims(judge, { question: c.question, answer: item.answer, ranges });
    return { score: r.faithfulness, faithfulness: r.faithfulness, claims: r.claims, supported: r.supported, noCitations: r.noCitations, claimList: r.claims_list };
  });
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { const n = argv[i + 1]; if (n && !n.startsWith('--')) { a[argv[i].slice(2)] = n; i += 1; } else a[argv[i].slice(2)] = true; }
  return a;
}

async function main(argv, { judge = null } = {}) {
  const args = parseArgs(argv);
  if (!args.gen) throw new Error('--gen <generation run dir> is required');
  const genDir = path.resolve(String(args.gen));
  const genManifest = JSON.parse(fs.readFileSync(path.join(genDir, 'manifest.json'), 'utf8'));
  const genItems = fs.readdirSync(path.join(genDir, 'items')).map((f) => JSON.parse(fs.readFileSync(path.join(genDir, 'items', f), 'utf8')).result).filter((r) => r.status === 'ok');
  const cases = new Map(Lib.loadHeldOut().map((c) => [c.id, c]));
  const j = judge ?? J.pinnedJudge();
  const nuggetDoc = args.nuggets ? require('../judge_v2/nuggets.cjs').loadNuggets({ set: String(args.nuggets) }) : null; // a draft or edited file is refused
  const reuseDir = args.reuse ? path.resolve(String(args.reuse)) : null;
  const reused = new Map(reuseDir ? fs.readdirSync(path.join(reuseDir, 'items')).map((f) => JSON.parse(fs.readFileSync(path.join(reuseDir, 'items', f), 'utf8'))).map((x) => [x.id, x.result]) : []);
  const run = harness.openRun({ goal: args.goal ?? 'gen_ablation_judge', resumeDir: args.resume,
    flags: { judgeVersion: J.SETTINGS.version, generationRun: path.basename(genDir), judgedTypes: JUDGED_TYPES,
      nuggets: nuggetDoc ? { set: args.nuggets, status: nuggetDoc.status, contentHash: nuggetDoc.contentHash } : 'none for held-out cases: recall not computed, combined = claim faithfulness',
      reusedFrom: reuseDir ? path.basename(reuseDir) : null, abstainedAnswerScore: 0, pass: J.SETTINGS.scoring.passThreshold, juror: 'claude only (Codex optional, not used)' },
    models: { judge: J.SETTINGS.judge.model, temperature: '0, enforced (MAX_THINKING_TOKENS=0, CLAUDE_CODE_EXTRA_BODY temperature 0)' }, prompts: J.promptHashes(), dataset: genManifest.dataset });
  const planned = genItems.map((i) => ({ id: `${i.config}|${i.caseId}`, item: i, c: cases.get(i.caseId) })).filter((p) => p.c)
    .sort((a, b) => a.id.localeCompare(b.id)).slice(0, args.limit ? Number(args.limit) : undefined);
  if (nuggetDoc) for (const p of planned) if (JUDGED_TYPES.includes(p.c.answerType) && p.c.referenceAnswer && !nuggetDoc.cases[p.c.id]) throw new Error(`no frozen nuggets for ${p.c.id}`);
  const quotaStop = (error, id) => {
    run.recordError(id, error);
    console.error(`stopping: ${error.message}\nresume with --resume ${path.relative(harness.REPO_ROOT, run.dir)}`);
    run.finish(planned.map((p) => p.id));
    process.exit(3);
  };
  await run.runItems(planned, async ({ item, c }) => {
    const abst = abstention(item.trace).abstained;
    const needsJudge = JUDGED_TYPES.includes(c.answerType) && c.referenceAnswer && !abst && item.answer.trim();
    const before = reused.get(`${item.config}|${c.id}`);
    // naive_rag answers were regenerated: its earlier records belong to answers that no longer exist
    const old = before && item.config !== 'naive_rag' ? before : null;
    if (nuggetDoc) {
      if (!needsJudge) return recordWithNuggets(c, item, null);
      const cachedFaith = old && !old.rejudged && isNum(old.faithfulness) ? { faithfulness: old.faithfulness, claims: old.claims } : null;
      try { return recordWithNuggets(c, item, await judgeCombined(j, c, item, nuggetDoc.cases[c.id].nuggets, cachedFaith)); } catch (error) {
        if (!error.quota) throw error;
        return quotaStop(error, `${item.config}|${c.id}`);
      }
    }
    if (old) return old;
    let faith = null;
    if (needsJudge) {
      try { faith = await judgeFaithfulness(j, c, item); } catch (error) {
        if (!error.quota) throw error;
        run.recordError(`${item.config}|${c.id}`, error);
        console.error(`stopping: ${error.message}\nresume with --resume ${path.relative(harness.REPO_ROOT, run.dir)}`);
        run.finish(planned.map((p) => p.id));
        process.exit(3);
      }
    }
    return recordOf(c, item, faith);
  }, { concurrency: Number(args.concurrency ?? 4), onProgress: ({ finished, todo }) => process.stderr.write(`\r${finished}/${todo}`) });
  process.stderr.write('\n');
  const fin = run.finish(planned.map((p) => p.id));
  console.log(JSON.stringify({ dir: path.relative(harness.REPO_ROOT, run.dir), ...fin, missingIds: undefined }, null, 2));
  return { dir: run.dir, ...fin };
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { abstention, namesTimeRange, recordOf, recordWithNuggets, judgeCombined, JUDGED_TYPES, main };
