'use strict';
/**
 * Judge v2: claim-level faithfulness, nugget-level correctness, borderline re-judging, jury and pairwise.
 * Every judgement is a yes/no style decision with a one-line reason generated BEFORE the verdict, from versioned
 * prompt files, on a pinned model. The score is computed here from the verdicts, never asked of the model.
 */
const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../lib/run-harness.cjs');
const scoring = require('./lib/scoring.cjs');
const { assertJurorAllowed, makeClaudeJudge } = require('./lib/llm.cjs');

const ROOT = __dirname;
// JUDGE_V2_SETTINGS picks an older frozen version, e.g. settings.v2.3.json.
const SETTINGS = JSON.parse(fs.readFileSync(path.join(ROOT, process.env.JUDGE_V2_SETTINGS || 'settings.json'), 'utf8'));
/** v2.3 and older asked the judge which citations support each claim; v2.4 does not. */
const judgedCitations = () => (SETTINGS.citations ?? 'judged') === 'judged';

/** The frozen Judge v2 client: pinned model, short system prompt, temperature 0. */
const pinnedJudge = () => makeClaudeJudge({ model: SETTINGS.judge.model, systemPrompt: SETTINGS.judge.systemPrompt, temperature: SETTINGS.judge.temperature.requested });

function loadPrompt(name) {
  const file = SETTINGS.prompts[name];
  if (!file) throw new Error(`unknown prompt ${name}`);
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  return { name, file, text, sha256: sha256(text) };
}

/** Content hashes of every prompt file, for the run manifest and the freeze. */
function promptHashes() {
  return Object.fromEntries(Object.keys(SETTINGS.prompts).map((n) => { const p = loadPrompt(n); return [p.file, p.sha256.slice(0, 16)]; }));
}

const buildPrompt = (name, data) => `${loadPrompt(name).text.trim()}\nDATA:\n${JSON.stringify(data)}`;

// Property order is the order the model writes: reason first, verdict after.
const SCHEMAS = {
  claims: {
    type: 'object', additionalProperties: false, required: ['claims'],
    properties: { claims: { type: 'array', maxItems: 40, items: {
      type: 'object', additionalProperties: false, required: ['claim', 'reason', 'verdict', 'supporting_citations'],
      properties: {
        claim: { type: 'string', maxLength: 400 },
        reason: { type: 'string', maxLength: 240 },
        verdict: { type: 'string', enum: ['supported', 'not_supported'] },
        supporting_citations: { type: 'array', items: { type: 'integer', minimum: 1 } },
      } } } },
  },
  claimsUncited: {
    type: 'object', additionalProperties: false, required: ['claims'],
    properties: { claims: { type: 'array', maxItems: 40, items: {
      type: 'object', additionalProperties: false, required: ['claim', 'reason', 'verdict'],
      properties: { claim: { type: 'string', maxLength: 400 }, reason: { type: 'string', maxLength: 240 }, verdict: { type: 'string', enum: ['supported', 'not_supported'] } } } } },
  },
  nuggetsExtract: {
    type: 'object', additionalProperties: false, required: ['nuggets'],
    properties: { nuggets: { type: 'array', minItems: 1, maxItems: 10, items: {
      type: 'object', additionalProperties: false, required: ['text', 'importance'],
      properties: { text: { type: 'string', maxLength: 300 }, importance: { type: 'string', enum: ['vital', 'okay'] } } } } },
  },
  nuggetJudge: {
    type: 'object', additionalProperties: false, required: ['nuggets'],
    properties: { nuggets: { type: 'array', maxItems: 10, items: {
      type: 'object', additionalProperties: false, required: ['id', 'reason', 'verdict'],
      properties: { id: { type: 'string' }, reason: { type: 'string', maxLength: 240 }, verdict: { type: 'string', enum: ['present', 'partial', 'absent'] } } } } },
  },
  pairwise: {
    type: 'object', additionalProperties: false, required: ['reason', 'verdict'],
    properties: { reason: { type: 'string', maxLength: 240 }, verdict: { type: 'string', enum: ['1', '2', 'tie'] } },
  },
};

// ------------------------------------------------------------------ one judgement each

async function judgeClaims(judge, { question, answer, ranges }) {
  const judged = judgedCitations();
  const out = await judge.json(buildPrompt('claims', { question, answer, citedRanges: ranges }), judged ? SCHEMAS.claims : SCHEMAS.claimsUncited);
  if (!Array.isArray(out?.claims)) throw new Error('claims judge returned no claims array');
  // A juror without schema enforcement can send strings or nulls here; keep integers only.
  const claims = out.claims.map((c) => ({ claim: String(c.claim), reason: String(c.reason), verdict: c.verdict,
    supporting_citations: (Array.isArray(c.supporting_citations) ? c.supporting_citations : []).map(Number).filter(Number.isInteger) }));
  if (claims.some((c) => c.verdict !== 'supported' && c.verdict !== 'not_supported')) throw new Error('claims judge returned an invalid verdict');
  const metrics = scoring.faithfulnessMetrics(claims, ranges.length);
  if (!judged) {
    const { supported } = metrics;
    return { claims_list: claims.map(({ supporting_citations, ...c }) => c), claims: metrics.claims, supported, faithfulness: metrics.faithfulness, noCitations: ranges.length === 0 };
  }
  return { claims_list: claims, ...metrics, noCitations: ranges.length === 0 };
}

const NUGGET_BATCH = 10; // the output schema allows at most 10 verdicts per call (SCHEMAS.nuggetJudge.maxItems)

async function judgeNuggets(judge, { question, answer, goldWindow, nuggets }) {
  // A case with more than NUGGET_BATCH nuggets (Goal 13A: 7 cases have 11 to 13) is judged in consecutive batches with the same prompt, each batch
  // listing its own nuggets; with 10 or fewer nuggets this is exactly one call, as before.
  const verdicts = [];
  for (let i = 0; i < nuggets.length; i += NUGGET_BATCH) {
    const batch = nuggets.slice(i, i + NUGGET_BATCH);
    const data = { question, answer, goldWindow, nuggets: batch.map((n) => ({ id: n.id, nugget: n.text, importance: n.importance })) };
    const out = await judge.json(buildPrompt('nuggetJudge', data), SCHEMAS.nuggetJudge);
    const got = (out?.nuggets ?? []).map((v) => ({ id: String(v.id), reason: String(v.reason), verdict: v.verdict }));
    const ids = new Set(got.map((v) => v.id));
    const missing = batch.filter((n) => !ids.has(n.id));
    if (missing.length) throw new Error(`nugget judge skipped ${missing.length} nugget(s): ${missing.map((n) => n.id).join(',')}`);
    verdicts.push(...got);
  }
  return { verdicts, ...scoring.nuggetRecall(nuggets, verdicts, { credit: SETTINGS.scoring.nuggetCredit, weight: SETTINGS.scoring.nuggetWeight }) };
}

async function extractNuggets(judge, { question, reference }) {
  const out = await judge.json(buildPrompt('nuggetsExtract', { question, reference }), SCHEMAS.nuggetsExtract);
  const list = (out?.nuggets ?? []).map((n, i) => ({ id: `n${i + 1}`, text: String(n.text).trim(), importance: n.importance }));
  if (!list.length || list.some((n) => !n.text || !['vital', 'okay'].includes(n.importance))) throw new Error('nugget extraction returned an invalid list');
  return list;
}

/** Both orders; only agreement counts. A and B are the two builds' answers. */
async function judgePairwise(judge, { question, goldWindow, reference, answerA, answerB }) {
  const ask = (first, second) => judge.json(buildPrompt('pairwise', { question, goldWindow, reference, answer1: first, answer2: second }), SCHEMAS.pairwise);
  const [one, two] = await Promise.all([ask(answerA, answerB), ask(answerB, answerA)]);
  return { ...scoring.combinePairwise(one.verdict, two.verdict), reasons: [one.reason, two.reason], verdicts: [one.verdict, two.verdict] };
}

// ------------------------------------------------------------------ borderline re-judging

/**
 * Samples once; when the score is within the band around the pass threshold, samples `extraSamples` more times and
 * takes the mean (and a majority pass). `sample()` returns an object with a numeric `score`.
 */
async function withBorderline(sample, settings = SETTINGS.scoring) {
  const first = await sample();
  const samples = [first];
  const borderline = scoring.isBorderline(first.score, settings);
  if (borderline) for (let i = 0; i < settings.extraSamples; i += 1) samples.push(await sample());
  const scores = samples.map((s) => s.score);
  return {
    score: scoring.mean(scores), pass: scoring.majorityPass(scores, settings.passThreshold),
    rejudged: borderline, samples,
  };
}

// ------------------------------------------------------------------ whole item

/** Faithfulness and nugget recall for one answer, each with the borderline rule. `scoreOf` picks the number to test. */
async function judgeItem(judge, c, response, nuggets) {
  const ranges = require('./lib/data.cjs').citedRanges(c.fixture, response.citations);
  const gold = require('./lib/data.cjs').goldWindow(c.fixture, c.relevantEvidenceIds);
  const faithfulness = await withBorderline(async () => {
    const r = await judgeClaims(judge, { question: c.question, answer: response.answer, ranges });
    return { ...r, score: r.faithfulness };
  });
  const nugget = nuggets?.length
    ? await withBorderline(async () => {
      const r = await judgeNuggets(judge, { question: c.question, answer: response.answer, goldWindow: gold, nuggets });
      return { ...r, score: r.recall };
    })
    : null;
  return { faithfulness, nugget };
}

// ------------------------------------------------------------------ jury

/**
 * Runs `task(juror)` for every juror and reports each score and their mean. A juror from a family that wrote the
 * answers is refused before anything runs.
 */
async function runJury(jurors, task) {
  for (const j of jurors) {
    assertJurorAllowed(j.model, SETTINGS.deniedJurorFamilies);
    assertJurorAllowed(j.family, SETTINGS.deniedJurorFamilies);
  }
  const families = new Set(jurors.map((j) => j.family));
  const per = {};
  for (const j of jurors) per[j.id] = await task(j);
  const scores = Object.values(per).filter((v) => typeof v === 'number');
  return { jurors: jurors.map((j) => j.id), families: [...families], perJuror: per, jury: scoring.mean(scores), multiFamily: families.size > 1 };
}

module.exports = {
  SETTINGS, SCHEMAS, judgedCitations, pinnedJudge, loadPrompt, promptHashes, buildPrompt,
  judgeClaims, judgeNuggets, extractNuggets, judgePairwise, withBorderline, judgeItem, runJury,
};
