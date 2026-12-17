'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CONFIGS, NOT_RUN } = require('./configs.cjs');
const Score = require('./score.cjs');
const { expectationProblem } = require('./runner.cjs');

test('configs: run order, section summaries are not run, flags are the documented switches', () => {
  assert.deepEqual(CONFIGS.map((c) => c.name), ['full', 'naive_rag', 'no_verifier', 'no_sufficiency_check', 'transcript_only', 'no_reranker', 'no_evidence_guardrail']);
  assert.ok(NOT_RUN.no_section_summaries);
  assert.ok(!CONFIGS.some((c) => c.name === 'no_section_summaries'));
  assert.deepEqual(CONFIGS.find((c) => c.name === 'transcript_only').overrides, { USE_FRAME_EVIDENCE: false });
});

test('a flag that did not take effect is caught, not scored under the wrong label', () => {
  const nv = CONFIGS.find((c) => c.name === 'no_verifier');
  assert.match(expectationProblem(nv, { skippedNodes: [], nodeTimings: { verifierNode: 5 } }), /did not skip verifierNode/);
  // the turn ended before the verifier (a refusal): nothing to skip, not a failed flag
  assert.equal(expectationProblem(nv, { skippedNodes: [], nodeTimings: { queryRouterNode: 5 } }), null);
  assert.equal(expectationProblem(nv, { skippedNodes: ['verifierNode'] }), null);
  assert.match(expectationProblem(CONFIGS[0], { skippedNodes: ['verifierNode'] }), /full skipped/);
});

test('abstention is read from the trace, a fallback answer is not an abstention', () => {
  assert.deepEqual(Score.abstention({ recommendedAction: 'REFUSE_NO_CONTEXT', finalFailureSource: 'NO_CONTEXT', finalizationMode: 'FAILURE_FALLBACK' }), { abstained: true, degraded: false });
  assert.deepEqual(Score.abstention({ finalFailureSource: 'VERIFIER', finalizationMode: 'FAILURE_FALLBACK' }), { abstained: false, degraded: true });
  assert.deepEqual(Score.abstention({ recommendedAction: 'ANSWER', finalFailureSource: 'NONE', finalizationMode: 'SYNTHESIZED_GROUNDED' }), { abstained: false, degraded: false });
});

test('questions that name their time range', () => {
  for (const q of ['What is said at 2:15?', 'Between 30 and 45 seconds, what happens?', 'Quote the first minute', 'what is shown at timestamp 10s']) assert.ok(Score.namesTimeRange(q), q);
  for (const q of ['What did the speaker say about the dog?', 'Who is in the kitchen?']) assert.ok(!Score.namesTimeRange(q), q);
});

const fixture = { chunks: [{ id: 'e1', reelId: 'R', startTime: 10, endTime: 40, evidenceText: 'hello', evidenceType: 'TRANSCRIPT' }], scenes: [] };
const c = { id: 'c1', answerType: 'SEMANTIC_FACTS', bucket: 'TRANSCRIPT', question: 'What is said?', referenceAnswer: 'hello', fixture, relevantEvidenceIds: ['e1'] };

test('record: an abstention on an answerable question scores 0, an answer takes its faithfulness, citations are code-computed', () => {
  const cited = [{ reelId: 'R', startTime: 12, endTime: 38, evidenceType: 'TRANSCRIPT' }];
  const ab = Score.recordOf(c, { config: 'full', trace: { recommendedAction: 'REFUSE_NO_CONTEXT' }, citations: cited }, null);
  assert.equal(ab.combined, 0); assert.equal(ab.pass, false); assert.equal(ab.abstained, true);
  const ok = Score.recordOf(c, { config: 'full', trace: {}, citations: cited }, { pass: true, rejudged: false, samples: [{ faithfulness: 0.8, claims: 5 }] });
  assert.equal(ok.combined, 0.8); assert.equal(ok.pass, true); assert.ok(ok.citation.goldOverlapShare === 1 && ok.citation.bestGoldIou > 0.8);
  const none = Score.recordOf(c, { config: 'full', trace: {}, citations: cited }, { pass: false, samples: [{ faithfulness: null }] });
  assert.equal(none.combined, null); assert.equal(none.scoredAs, 'no claims to check');
  const other = Score.recordOf({ ...c, answerType: 'ACCESS_DENIAL' }, { config: 'full', trace: {}, citations: [] }, null);
  assert.equal(other.judgedType, false); assert.equal(other.combined, undefined);
});

test('analysis: tables, Holm over configurations, a clear difference is significant and a null one is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'genabl-'));
  const gen = path.join(dir, 'gen'); const sc = path.join(dir, 'sc');
  for (const d of [gen, sc]) fs.mkdirSync(path.join(d, 'items'), { recursive: true });
  fs.writeFileSync(path.join(gen, 'manifest.json'), JSON.stringify({ flags: { cases: 30 } }));
  let n = 0;
  const put = (d, r) => fs.writeFileSync(path.join(d, 'items', `${n++}.json`), JSON.stringify({ id: String(n), result: r }));
  const mk = (cfg, i) => ({ config: cfg, caseId: `c${i}`, answerType: 'SEMANTIC_FACTS', bucket: i % 4 === 0 ? 'VISUAL' : 'TRANSCRIPT', abstained: false, degraded: false, judgedType: true, namesTimeRange: i % 5 === 0,
    cluster: `v${i % 10}`, citation: { goldOverlapShare: 1, bestGoldIou: 0.5, timedCitations: 1, goldIntervals: 1, pointGoldIntervals: 0 } });
  for (const cfg of ['full', 'naive_rag', 'no_verifier', 'no_reranker']) for (let i = 0; i < 30; i += 1) {
    put(gen, { config: cfg, caseId: `c${i}`, status: 'ok', attempts: [{ n: 1, kind: 'ok' }], wallMs: 1000 + i, trace: { latencyMs: 900 + i, nodeTimings: { draftAnswerNode: 100 + i }, skippedNodes: [] } });
    const base = 0.9 - (i % 3) * 0.05;
    const v = cfg === 'naive_rag' ? base - 0.3 - (i % 4) * 0.01 : base + (cfg === 'no_verifier' ? (i % 2 ? 0.01 : -0.01) : 0);
    put(sc, { ...mk(cfg, i), combined: v, faithfulness: v, pass: v >= 0.7 });
  }
  const py = path.join(__dirname, 'analyze.py');
  execFileSync('python3', ['-I', py, gen, sc], { cwd: path.join(__dirname, '..', 'stats') });
  const comps = fs.readFileSync(path.join(gen, 'comparisons.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  const head = comps[0]; const idx = (k) => head.indexOf(k);
  const row = (cfg, metric, pop = '68 judged content cases') => comps.slice(1).find((r) => r[idx('config')] === cfg && r[idx('metric')] === metric && r[idx('population')] === pop);
  assert.equal(row('naive_rag', 'combined')[idx('significant')], 'True');
  assert.ok(Number(row('naive_rag', 'combined')[idx('diff')]) < -0.25);
  assert.equal(row('no_verifier', 'combined')[idx('significant')], 'False');
  assert.ok(row('naive_rag', 'combined', 'VISUAL questions (SCENE_DESCRIPTION)'));
  for (const f of ['table.csv', 'table_visual.csv', 'table_latency.csv', 'table_citations.csv', 'failures.csv', 'analysis.json']) assert.ok(fs.existsSync(path.join(gen, f)), f);
  assert.match(fs.readFileSync(path.join(gen, 'table.csv'), 'utf8'), /no_verifier/);
  // no_reranker is out of the headline table and stays in comparisons.csv, marked
  assert.doesNotMatch(fs.readFileSync(path.join(gen, 'table.csv'), 'utf8'), /no_reranker/);
  assert.match(row('no_reranker', 'combined').join(','), /uninformative in a fixture replay/);
  // the head table carries the difference, interval and Holm p of each metric
  const table = fs.readFileSync(path.join(gen, 'table.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  for (const col of ['combined_diff_vs_full', 'combined_p_holm', 'nugget_recall_lo', 'false_abstention_rate', 'abstention_recall']) assert.ok(table[0].includes(col), col);
  assert.ok(!table[0].includes('abstention_precision') && !table[0].includes('abstention_rate'));
  assert.ok(fs.existsSync(path.join(gen, 'table_refusal_clarify.csv')));
});

test('nugget mode: combined is the mean of faithfulness and nugget recall; an abstention on an answerable question is 0', async () => {
  const S = require('./score.cjs');
  const c = { id: 'x', answerType: 'SEMANTIC_FACTS', bucket: 'TRANSCRIPT', question: 'q', referenceAnswer: 'ref', relevantEvidenceIds: [], fixture: { chunks: [] } };
  const item = { config: 'full', answer: 'a', citations: [], trace: {} };
  const rec = S.recordWithNuggets(c, item, { score: 0.8, pass: true, rejudged: false, samples: [{ faithfulness: 1, recall: 0.6, vitalRecall: 0.5, claims: 2, nuggetCounts: { present: 1, partial: 1, absent: 0 } }] });
  assert.equal(rec.combined, 0.8); assert.equal(rec.faithfulness, 1); assert.equal(rec.nuggetRecall, 0.6); assert.equal(rec.pass, true);
  const abst = S.recordWithNuggets(c, { ...item, trace: { recommendedAction: 'REFUSE_NO_CONTEXT' } }, null);
  assert.equal(abst.combined, 0); assert.equal(abst.nuggetRecall, 0); assert.equal(abst.pass, false);
  const other = S.recordWithNuggets({ ...c, answerType: 'ACCESS_DENIAL', referenceAnswer: null }, item, null);
  assert.equal(other.judgedType, false); assert.equal(other.combined, undefined);
});

test('case selection: the answer-model comparison covers the 68 content and 24 abstention cases, nothing else', () => {
  const L = require('./lib.cjs');
  const cases = [['SEMANTIC_FACTS', 3], ['QUOTE', 2], ['ABSTENTION', 4], ['ACCESS_DENIAL', 5], ['NORMAL_CHAT', 1]].flatMap(([answerType, n]) => Array.from({ length: n }, (_, i) => ({ id: `${answerType}${i}`, answerType })));
  assert.equal(L.selectCases(cases, 'answer-models').length, 9);
  assert.equal(L.selectCases(cases, 'content').length, 5);
  assert.equal(L.selectCases(cases, 'ABSTENTION,QUOTE').length, 6);
  assert.equal(L.selectCases(cases, undefined).length, cases.length);
});

test('env overrides: non-secret AI settings only, applied to the worker environment and nowhere else', () => {
  const L = require('./lib.cjs');
  const env = { AI_CLOUDFLARE_LLM_MODEL: 'a' };
  L.applyOverrides(env, { AI_CLOUDFLARE_LLM_MODEL: 'b', AI_CLOUDFLARE_LLM_EXTRA_BODY: '{"reasoning_effort":"low"}', AI_CLOUDFLARE_LLM_ENABLED: false });
  assert.deepEqual(env, { AI_CLOUDFLARE_LLM_MODEL: 'b', AI_CLOUDFLARE_LLM_EXTRA_BODY: '{"reasoning_effort":"low"}', AI_CLOUDFLARE_LLM_ENABLED: 'false' });
  for (const bad of ['CLOUDFLARE_API_TOKEN', 'DATABASE_URL', 'AI_SOME_API_KEY', 'PATH', 'OLLAMA_BASE_URL']) assert.throws(() => L.applyOverrides({}, { [bad]: 'x' }), /not allowed/, bad);
});

test('worker client: hosted usage lines and fallback warnings are collected per request, never mixed into the log text', () => {
  const L = require('./lib.cjs');
  const c = new L.WorkerClient({ env: {}, logFile: '/dev/null' });
  assert.equal(c.noteLine('__CFUSAGE__{"model":"m","status":200,"promptTokens":10,"completionTokens":5,"neurons":1.5}'), true);
  assert.equal(c.noteLine('[Nest] WARN Cloudflare failed for ANSWER; falling back to Ollama: HTTP 429'), false);
  assert.equal(c.hosted.length, 1); assert.deepEqual(c.fallbacks, ['ANSWER']);
});
