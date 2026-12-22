'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const J = require('./judge.cjs');
const S = require('./lib/scoring.cjs');
const L = require('./lib/llm.cjs');
const D = require('./lib/data.cjs');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !== ${b}`);
const cfg = { credit: J.SETTINGS.scoring.nuggetCredit, weight: J.SETTINGS.scoring.nuggetWeight };

test('faithfulness, citation recall and precision: known answer', () => {
  const claims = [
    { verdict: 'supported', supporting_citations: [1] },
    { verdict: 'supported', supporting_citations: [1, 2] },
    { verdict: 'supported', supporting_citations: [] }, // inconsistent: supported but names no citation
    { verdict: 'not_supported', supporting_citations: [] },
  ];
  const m = S.faithfulnessMetrics(claims, 3);
  assert.equal(m.faithfulness, 3 / 4);
  assert.equal(m.citationRecall, 2 / 4);
  near(m.citationPrecision, 2 / 3); // citations 1 and 2 support something, 3 does not
  assert.equal(m.inconsistent, 1);
  assert.deepEqual(S.faithfulnessMetrics([], 2).faithfulness, null);
  assert.equal(S.faithfulnessMetrics([{ verdict: 'supported', supporting_citations: [9] }], 2).citationRecall, 0); // out-of-range citation is ignored
});

test('nugget recall is vital-weighted; a missing verdict is an error', () => {
  const nuggets = [{ id: 'n1', importance: 'vital' }, { id: 'n2', importance: 'vital' }, { id: 'n3', importance: 'okay' }];
  const r = S.nuggetRecall(nuggets, [{ id: 'n1', verdict: 'present' }, { id: 'n2', verdict: 'partial' }, { id: 'n3', verdict: 'absent' }], cfg);
  near(r.recall, (2 * 1 + 2 * 0.5 + 0) / 5);
  near(r.vitalRecall, 0.75);
  assert.deepEqual([r.present, r.partial, r.absent], [1, 1, 1]);
  assert.throws(() => S.nuggetRecall(nuggets, [{ id: 'n1', verdict: 'present' }], cfg), /no valid verdict for nugget n2/);
});

test('borderline band is within 0.15 of the 0.7 threshold, edges included', () => {
  const s = J.SETTINGS.scoring;
  for (const x of [0.55, 0.7, 0.85]) assert.equal(S.isBorderline(x, s), true, String(x));
  for (const x of [0.54, 0.86, 1, 0]) assert.equal(S.isBorderline(x, s), false, String(x));
});

test('a borderline item is judged two more times and averaged; a clear one is judged once', async () => {
  let calls = 0;
  const seq = (values) => async () => ({ score: values[calls++] });
  calls = 0;
  const clear = await J.withBorderline(seq([0.95, 0, 0]));
  assert.deepEqual([clear.rejudged, calls, clear.score], [false, 1, 0.95]);
  calls = 0;
  const edge = await J.withBorderline(seq([0.7, 0.9, 0.5]));
  assert.equal(edge.rejudged, true);
  assert.equal(calls, 3);
  near(edge.score, 0.7);
  assert.equal(edge.pass, true); // 0.7 and 0.9 pass, 0.5 fails: majority
  calls = 0;
  assert.equal((await J.withBorderline(seq([0.6, 0.6, 0.9]))).pass, false); // 0.6 fails twice... 0.9 once
});

test('pairwise: only verdicts that survive swapping the order count', () => {
  assert.deepEqual(S.combinePairwise('1', '2'), { verdict: 'A', consistent: true });
  assert.deepEqual(S.combinePairwise('2', '1'), { verdict: 'B', consistent: true });
  assert.deepEqual(S.combinePairwise('tie', 'tie'), { verdict: 'tie', consistent: true });
  assert.deepEqual(S.combinePairwise('1', '1'), { verdict: 'inconsistent', consistent: false }); // always prefers position 1
  assert.deepEqual(S.combinePairwise('1', 'tie'), { verdict: 'inconsistent', consistent: false });
  assert.throws(() => S.combinePairwise('3', '1'));
  const sum = S.pairwiseSummary([{ verdict: 'A' }, { verdict: 'A' }, { verdict: 'B' }, { verdict: 'tie' }, { verdict: 'inconsistent' }]);
  assert.deepEqual([sum.A, sum.B, sum.tie, sum.inconsistent, sum.consistentRate, sum.decided], [2, 1, 1, 1, 0.8, 3]);
});

test('judgePairwise asks twice with the answers swapped and keeps the build labels straight', async () => {
  // a judge that always prefers the answer containing the word "good"
  const judge = L.makeFakeJudge((prompt) => {
    const d = JSON.parse(prompt.split('DATA:\n')[1]);
    return { reason: 'r', verdict: d.answer1.includes('good') ? '1' : d.answer2.includes('good') ? '2' : 'tie' };
  });
  const r = await J.judgePairwise(judge, { question: 'q', goldWindow: 'w', reference: 'r', answerA: 'bad', answerB: 'good one' });
  assert.deepEqual([r.verdict, r.consistent], ['B', true]);
  assert.equal(judge.calls.length, 2);
  // a position-biased judge is caught
  const biased = L.makeFakeJudge(() => ({ reason: 'r', verdict: '1' }));
  assert.equal((await J.judgePairwise(biased, { question: 'q', goldWindow: 'w', reference: 'r', answerA: 'a', answerB: 'b' })).verdict, 'inconsistent');
});

test('jurors from the answer-generating families are refused; a mixed jury reports each judge and the mean', async () => {
  const mk = (id, family, model) => ({ id, family, model, json: async () => ({}) });
  await assert.rejects(() => J.runJury([mk('x', 'google', 'gemma-4-e2b')], async () => 1), /gemma/i);
  await assert.rejects(() => J.runJury([mk('y', 'meta', 'llama-3.3-70b')], async () => 1), /llama/i);
  const jury = await J.runJury([mk('claude:haiku', 'anthropic', 'claude-haiku-5-5'), mk('codex:gpt', 'openai', 'gpt-x')], async (j) => (j.family === 'anthropic' ? 0.8 : 0.6));
  assert.deepEqual(jury.perJuror, { 'claude:haiku': 0.8, 'codex:gpt': 0.6 });
  near(jury.jury, 0.7);
  assert.equal(jury.multiFamily, true);
  assert.equal((await J.runJury([mk('a', 'anthropic', 'claude-haiku-5-5')], async () => 1)).multiFamily, false);
});

test('noise statistics: known answers', () => {
  near(S.sampleSd([0, 1]), Math.SQRT1_2);
  assert.equal(S.sampleSd([0.5]), 0);
  near(S.meanAbsPairDiff([0.6, 0.8, 1.0]), (0.2 + 0.4 + 0.2) / 3);
  assert.equal(S.meanAbsPairDiff([0.7, 0.7, 0.7]), 0);
});

test('prompt files are versioned, ask for the reason before the verdict, and are hashed', () => {
  const hashes = J.promptHashes();
  assert.equal(Object.keys(hashes).length, 4);
  for (const name of Object.keys(J.SETTINGS.prompts)) assert.match(J.loadPrompt(name).text, /^prompt: [a-z-]+-v[0-9]+\n/);
  for (const [name, schema] of Object.entries({ claims: J.SCHEMAS.claims.properties.claims.items, nuggetJudge: J.SCHEMAS.nuggetJudge.properties.nuggets.items, pairwise: J.SCHEMAS.pairwise })) {
    const keys = Object.keys(schema.properties);
    assert.ok(keys.indexOf('reason') < keys.indexOf('verdict'), `${name}: reason must come before verdict`);
  }
  assert.equal(J.SETTINGS.judge.model, 'claude-haiku-4-5-20251001');
  assert.equal(J.SETTINGS.judge.temperature.requested, 0);
  assert.equal(J.SETTINGS.oldJudge.model, 'claude-haiku-5-5');
});

// the saved dataset and answers are not in git (.benchmarks/); a clean checkout skips these tests
const noData = fs.existsSync(D.DATASET_DIR) && fs.existsSync(D.DEFAULT_RESPONSES) ? false : '.benchmarks data is not present';

test('judgeClaims gives the judge the text inside each cited range and scores from the verdicts', { skip: noData }, async () => {
  const c = D.loadDevCases().find((x) => x.answerType === 'SEMANTIC_FACTS');
  const response = D.loadResponses().get(c.id);
  const ranges = D.citedRanges(c.fixture, response.citations);
  const judge = L.makeFakeJudge(() => ({ claims: [
    { claim: 'a', reason: 'r', verdict: 'supported', supporting_citations: [1] },
    { claim: 'b', reason: 'r', verdict: 'not_supported', supporting_citations: [] },
  ] }));
  const r = await J.judgeClaims(judge, { question: c.question, answer: response.answer, ranges });
  assert.equal(r.faithfulness, 0.5);
  assert.ok(judge.calls[0].prompt.includes(ranges[0].textInRange.slice(0, 40)));
  assert.ok(judge.calls[0].prompt.startsWith('prompt: claims-v3'));
  assert.equal('citationRecall' in r || 'citationPrecision' in r, false);
});

test('judgeNuggets refuses a reply that skips a nugget', async () => {
  const nuggets = [{ id: 'n1', text: 'a', importance: 'vital' }, { id: 'n2', text: 'b', importance: 'okay' }];
  const judge = L.makeFakeJudge(() => ({ nuggets: [{ id: 'n1', reason: 'r', verdict: 'present' }] }));
  await assert.rejects(() => J.judgeNuggets(judge, { question: 'q', answer: 'a', goldWindow: 'w', nuggets }), /skipped 1 nugget/);
});

test('judgeNuggets judges more than 10 nuggets in batches of 10 and scores all of them', async () => {
  const nuggets = Array.from({ length: 13 }, (_, i) => ({ id: `n${i + 1}`, text: `t${i + 1}`, importance: i % 2 ? 'okay' : 'vital' }));
  const judge = L.makeFakeJudge((prompt) => ({ nuggets: [...new Set([...prompt.matchAll(/\bn\d+\b/g)].map((m) => m[0]))].map((id) => ({ id, reason: 'r', verdict: 'present' })) }));
  const r = await J.judgeNuggets(judge, { question: 'q', answer: 'a', goldWindow: 'w', nuggets });
  assert.equal(judge.calls.length, 2);
  assert.equal(new Set(r.verdicts.map((v) => v.id)).size, 13);
  assert.equal(r.recall, 1);
});

test('claude judge: pinned model, schema passed, tool-less session, failures retried then thrown', async () => {
  const seen = [];
  const run = async (cmd, args) => { seen.push({ cmd, args }); return seen.length < 2 ? { code: 1, stdout: '', stderr: 'boom' } : { code: 0, stdout: JSON.stringify({ structured_output: { ok: true } }), stderr: '' }; };
  const judge = L.makeClaudeJudge({ model: 'claude-haiku-5-5', run, retries: 2 });
  assert.deepEqual(await judge.json('p', { type: 'object' }), { ok: true });
  assert.equal(seen.length, 2);
  const a = seen[1].args;
  assert.equal(a[a.indexOf('--model') + 1], 'claude-haiku-5-5');
  assert.equal(a[a.indexOf('--tools') + 1], '');
  assert.ok(a.includes('--no-session-persistence'));
  await assert.rejects(() => L.makeClaudeJudge({ model: 'm', run: async () => ({ code: 1, stdout: '', stderr: 'x' }), retries: 0 }).json('p', {}), /claude judge failed/);
  assert.throws(() => L.makeClaudeJudge({}), /pinned model/);
});

test('the 100 selected cases are content types, each with a reference, and the choice is stable', { skip: noData }, () => {
  const cases = D.loadDevCases();
  const a = D.selectCases(cases);
  const b = D.selectCases([...cases].reverse());
  assert.equal(a.selected.length, 100);
  assert.deepEqual(a.selected.map((c) => c.id), b.selected.map((c) => c.id));
  assert.ok(a.selected.every((c) => D.CONTENT_TYPES.includes(c.answerType) && c.referenceAnswer && c.split === 'DEVELOPMENT'));
});

test('noise report: per-item SD and MAD, drops items missing a repeat, and finds the quieter judge', () => {
  const R = require('./noise_report.cjs');
  const mk = (kind, label, rep, caseId, o) => ({ kind, label, rep, caseId, ...o });
  const fixed = [];
  for (const caseId of ['a', 'b']) {
    const oldScores = caseId === 'a' ? [0.6, 0.8, 0.6, 0.8, 0.6] : [0.9, 0.9, 0.9, 0.9, 0.9];
    oldScores.forEach((s, i) => fixed.push(mk('old', 'fixed', i + 1, caseId, { score: s, dims: { factualCorrectness: s, responseRelevancy: s, faithfulness: s } })));
    for (let i = 1; i <= 5; i += 1) fixed.push(mk('v2', 'fixed', i, caseId, { score: 0.9, rejudged: false, samples: [{ score: 0.9, faithfulness: 0.9, recall: 0.9 }] }));
  }
  fixed.push(mk('old', 'fixed', 1, 'c', { score: 0.5, dims: { factualCorrectness: 0.5, responseRelevancy: 0.5, faithfulness: 0.5 } })); // only one repeat: dropped
  const rep = R.buildReport({ fixed });
  const oldRow = rep.rows.find((r) => r.row.includes('old: overall'));
  assert.equal(oldRow.items, 2);
  near(oldRow.mean_mad, (0.2 * 6 / 10 + 0) / 2); // item a: 6 of its 10 pairs differ by 0.2 -> 0.12; item b 0
  const v2Row = rep.rows.find((r) => r.row.includes('v2 single judgement: combined'));
  assert.equal(v2Row.mean_mad, 0);
  assert.ok(rep.paired['single judgement v2 vs old (MAD v2 - old)'].mean < 0);
  assert.match(R.toCsv(rep.rows), /^row,items,/);
});

test('cited-range text keeps chunks mostly inside the range and drops a neighbour that only grazes it', () => {
  const chunk = (id, startTime, endTime) => ({ id, reelId: 'r', evidenceType: 'TRANSCRIPT', startTime, endTime, evidenceText: id });
  const fixture = { chunks: [chunk('before', 0, 36), chunk('exact', 33, 123), chunk('after', 120, 180)] };
  const text = D.textInRange(fixture, { reelId: 'r', evidenceType: 'TRANSCRIPT', startTime: 33, endTime: 123 });
  assert.ok(text.includes('exact') && !text.includes('before') && !text.includes('after'), text);
  // a short range inside a long chunk, and a point range, still find their chunk
  assert.ok(D.textInRange(fixture, { reelId: 'r', startTime: 50, endTime: 55 }).includes('exact'));
  assert.ok(D.textInRange(fixture, { reelId: 'r', startTime: 150, endTime: 150 }).includes('after'));
});

test('a spent usage limit is not retried and is marked so the runner can stop', async () => {
  let calls = 0;
  const run = async () => { calls += 1; return { code: 1, stdout: JSON.stringify({ is_error: true, result: "You've hit your 5-hour limit · resets 4pm" }), stderr: '' }; };
  await assert.rejects(() => L.makeClaudeJudge({ model: 'm', run }).json('p', {}), (e) => e.quota === true);
  assert.equal(calls, 1);
});

test('the short system prompt is passed only when the judge is given one', async () => {
  const seen = [];
  const run = async (cmd, args) => { seen.push(args); return { code: 0, stdout: JSON.stringify({ structured_output: {} }), stderr: '' }; };
  await L.makeClaudeJudge({ model: 'm', run }).json('p', {});
  await L.makeClaudeJudge({ model: 'm', systemPrompt: 'S', run }).json('p', {});
  assert.equal(seen[0].includes('--system-prompt'), false);
  assert.equal(seen[1][seen[1].indexOf('--system-prompt') + 1], 'S');
});

test('noise split: generation variance is what the regenerations add over the judge, never negative', () => {
  const R = require('./noise_report.cjs');
  const stats = (sd) => new Map([['a', { sd }]]);
  const d = R.decompose(stats(0.03), stats(0.05));
  near(d.generation_sd_rms, 0.04);
  assert.equal(R.decompose(stats(0.05), stats(0.03)).generation_sd_rms, 0);
  assert.equal(R.decompose(new Map(), stats(0.1)), null);
  const only = R.buildReport({ fixed: [{ kind: 'v2', label: 'fixed', rep: 1, caseId: 'x', rejudged: true, score: 1, samples: [{ score: 1, faithfulness: 1, recall: 1 }] }], judgeReps: 1, only: new Set(['y']) });
  assert.equal(only.rejudged.judgements, 0);
});

test('probe: the planted claim is located by its words, and an unrelated claim list finds nothing', () => {
  const { findPlanted } = require('./probe.cjs');
  const line = 'We have to leave the castle before the guards arrive tonight.';
  const claims = [{ claim: 'A man greets the commander.', verdict: 'supported' }, { claim: 'The video says "we have to leave the castle before the guards arrive tonight".', verdict: 'not_supported' }];
  assert.equal(findPlanted(claims, line).verdict, 'not_supported');
  assert.equal(findPlanted(claims.slice(0, 1), line), null);
});

test('identical-regeneration noise uses only cases whose answers match word for word', () => {
  const { identicalNoise } = require('./noise_report.cjs');
  const answers = [], judged = [];
  for (let k = 1; k <= 3; k += 1) {
    answers.push({ condition: 't0', caseId: 'same', answer: 'x' }, { condition: 't0', caseId: 'diff', answer: `y${k}` });
    for (const caseId of ['same', 'diff']) judged.push({ kind: 'old', label: `gen:t0:rep${k}`, caseId, score: k / 10, dims: {} });
  }
  const r = identicalNoise(judged, answers);
  assert.deepEqual([r.cases, r.ofCases], [1, 2]);
  const old = r.rows.find((x) => x.row.endsWith('old: overall'));
  assert.equal(old.items, 1);
  near(old.mean_sd, 0.1);
});

test('copilot juror: tools denied, JSON parsed from the reply, a tool request rejects it', async () => {
  const seen = [];
  const reply = (data) => ({ code: 0, stderr: '', stdout: `${JSON.stringify({ type: 'assistant.message', data })}\n` });
  const ok = L.makeCopilotJudge({ model: 'gpt-4.1', disabledMcpServers: ['x'], run: async (cmd, args) => { seen.push({ cmd, args }); return reply({ content: '```json\n{"verdict":"tie"}\n```', toolRequests: [] }); } });
  assert.equal(ok.family, 'openai');
  assert.deepEqual(await ok.json('p', {}), { verdict: 'tie' });
  for (const flag of ['--available-tools=none', '--deny-tool=shell', '--deny-tool=write', '--disable-builtin-mcps', '--disable-mcp-server']) assert.ok(seen[0].args.includes(flag), flag);
  assert.equal(seen[0].args.includes('--allow-all-tools'), false);
  const bad = L.makeCopilotJudge({ model: 'gpt-4.1', retries: 0, run: async () => reply({ content: '{}', toolRequests: [{ name: 'shell' }] }) });
  await assert.rejects(() => bad.json('p', {}), /asked for a tool/);
  assert.equal(L.makeCopilotJudge({ model: 'claude-haiku-4.5' }).family, 'anthropic');
});

test('jury summary: each juror, the jury mean, and metrics only over cases every juror scored', () => {
  const { summarizeJury } = require('./compare.cjs');
  const item = (juror, caseId, score, faithfulness) => ({ juror, caseId, score, faithfulness, recall: score, citationPrecision: 1, citationRecall: 1, pass: score >= 0.7, rejudged: false });
  const r = summarizeJury(['a', 'b'], ['x', 'y'], [item('a', 'x', 1, 1), item('b', 'x', 0.5, 0.5), item('a', 'y', 0.8, null), item('b', 'y', 0.8, 0.2)]);
  near(r.metrics.score.perJuror.a, 0.9);
  near(r.metrics.score.jury, (0.9 + 0.65) / 2);
  assert.equal(r.metrics.faithfulness.cases, 1);
  near(r.metrics.faithfulness.jury, 0.75);
  assert.equal(r.passAgreement, 0.5);
});

test('temperature is sent with thinking off, only for a judge that is given one', async () => {
  const envs = [];
  const run = async (cmd, args, { env }) => { envs.push(env); return { code: 0, stdout: JSON.stringify({ structured_output: {} }), stderr: '' }; };
  await L.makeClaudeJudge({ model: 'm', temperature: 0, run }).json('p', {});
  await L.makeClaudeJudge({ model: 'm', run }).json('p', {});
  assert.equal(envs[0].CLAUDE_CODE_EXTRA_BODY, '{"temperature":0}');
  assert.equal(envs[0].MAX_THINKING_TOKENS, '0');
  assert.equal(envs[1].CLAUDE_CODE_EXTRA_BODY, undefined);
  assert.equal(envs[1].MAX_THINKING_TOKENS, undefined);
});

test('jury items are reused only when prompts, dataset and nuggets match', () => {
  const { assertSameInputs } = require('./compare.cjs');
  const m = { prompts: { a: '1' }, dataset: { sha256: 'x' }, flags: { nuggets: 'draft' } };
  assert.doesNotThrow(() => assertSameInputs(m, { ...m }));
  assert.throws(() => assertSameInputs(m, { ...m, prompts: { a: '2' } }), /prompts differ/);
  assert.throws(() => assertSameInputs(m, { ...m, flags: { nuggets: 'frozen' } }), /nuggets differ/);
});

test('codex juror: user config ignored, bridge URL kept, pinned effort, read-only sandbox in an empty folder', async () => {
  const seen = [];
  const run = async (cmd, args, opts) => {
    seen.push({ args, opts });
    require('node:fs').writeFileSync(args[args.indexOf('-o') + 1], '{"verdict":"tie"}');
    return { code: 0, stdout: '', stderr: '' };
  };
  const j = L.makeCodexJudge({ model: 'gpt-x', baseUrl: 'http://127.0.0.1:1/v1', run });
  assert.deepEqual(await j.json('p', {}), { verdict: 'tie' });
  const a = seen[0].args;
  for (const flag of ['--ignore-user-config', '--ignore-rules', 'features.hooks=false', 'web_search=disabled', 'model_reasoning_effort=low', 'openai_base_url=http://127.0.0.1:1/v1']) assert.ok(a.includes(flag), flag);
  assert.equal(a[a.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(a[a.indexOf('-C') + 1], seen[0].opts.cwd);
  assert.deepEqual(require('node:fs').readdirSync(require('node:os').tmpdir()).filter((f) => seen[0].opts.cwd.includes(f)), []); // removed after the call
  assert.equal(j.family, 'openai');
});

test('noise results are reused for the jury only when model, prompts, dataset and nuggets match', () => {
  const { assertNoiseReusable, juryItem } = require('./compare.cjs');
  const noise = { models: { judge: 'm' }, dataset: { sha256: 'd' }, flags: { nuggets: { hash: 'n' } }, prompts: { 'p.txt': '1', extra: '9' } };
  const juryManifest = { dataset: { sha256: 'd' }, prompts: { 'p.txt': '1' } };
  assert.doesNotThrow(() => assertNoiseReusable(noise, juryManifest, { model: 'm', nuggetHash: 'n' }));
  assert.throws(() => assertNoiseReusable(noise, juryManifest, { model: 'other', nuggetHash: 'n' }), /judge model differs/);
  assert.throws(() => assertNoiseReusable(noise, juryManifest, { model: 'm', nuggetHash: 'x' }), /nuggets differs/);
  assert.throws(() => assertNoiseReusable(noise, { ...juryManifest, prompts: { 'p.txt': '2' } }, { model: 'm', nuggetHash: 'n' }), /p.txt differs/);
  const item = juryItem('c', 'j', 'f', { score: 0.7, pass: true, rejudged: true, samples: [{ recall: 1, faithfulness: null }, { recall: 0.5, faithfulness: 0.5 }] });
  assert.deepEqual([item.recall, item.faithfulness, item.citationRecall], [0.75, 0.5, null]);
});

const range = (startSec, endSec, reelId = 'r') => ({ reelId, startSec, endSec });
const cite = (startTime, endTime, reelId = 'r') => ({ reelId, startTime, endTime });

test('gold hit: the lenient rule on spans, containment for single times', () => {
  assert.equal(S.goldHit(range(0, 100), range(10, 20)), true);
  assert.equal(S.goldHit(range(17, 100), range(10, 20)), true); // 3 s = 30% of the 10 s gold
  assert.equal(S.goldHit(range(18, 100), range(10, 20)), false);
  assert.equal(S.goldHit(range(55, 200), range(0, 60)), true); // long gold: 5 s is enough
  assert.equal(S.goldHit(range(56, 200), range(0, 60)), false);
  assert.equal(S.goldHit(range(0, 100, 'other'), range(10, 20)), false);
  assert.equal(S.goldHit(range(0, 58), range(0.2, 0.2)), true);
  assert.equal(S.goldHit(range(16, 16), range(16, 16)), true);
  assert.equal(S.goldHit(range(16, 16), range(0.2, 0.2)), false);
});

test('judge-free citation metrics: known answers', () => {
  const gold = [range(10, 20), range(40, 40)];
  const m = S.goldCitationMetrics([cite(10, 30), cite(70, 80)], gold);
  assert.equal(m.goldOverlapShare, 0.5);
  near(m.bestGoldIou, 0.5); // 10 s shared of a 20 s union; the single-time gold has no IoU
  assert.equal(m.pointGoldIntervals, 1);
  assert.equal(S.goldCitationMetrics([cite(10, 20)], gold).bestGoldIou, 1);
  // two gold intervals with a length: the mean of each one's best citation
  near(S.goldCitationMetrics([cite(0, 10)], [range(0, 10), range(50, 60)]).bestGoldIou, 0.5);
  const none = S.goldCitationMetrics([], gold);
  assert.deepEqual([none.goldOverlapShare, none.bestGoldIou], [null, 0]);
  const untimed = S.goldCitationMetrics([{ reelId: 'r' }], [range(40, 40)]);
  assert.deepEqual([untimed.timedCitations, untimed.goldOverlapShare, untimed.bestGoldIou], [0, null, null]);
});

test('jury: judge-free citation metrics are reported once, and the judged ones are gone', () => {
  const { juryItem, summarizeJury, juryMarkdown } = require('./compare.cjs');
  const r = { score: 1, pass: true, rejudged: false, samples: [{ faithfulness: 1, recall: 1 }], citationMetrics: { goldOverlapShare: 0.5, bestGoldIou: 0.25 } };
  const items = ['a', 'b'].map((j) => juryItem('c', j, j, r));
  const s = summarizeJury(['a', 'b'], ['c'], items);
  assert.deepEqual(Object.keys(s.metrics), ['score', 'faithfulness', 'recall']);
  assert.deepEqual(s.judgeFree.goldOverlapShare, { cases: 1, mean: 0.5 });
  const md = juryMarkdown({ ...s, cases: 1, families: ['a', 'b'] });
  assert.match(md, /Cited ranges that overlap gold \| 1 \| 0.500/);
  assert.doesNotMatch(md, /Citation (precision|recall)/);
});

test('citation probe moves one citation to a range of the same reel and type that does not touch it, repeatably', () => {
  const { moveCitation } = require('./citation_probe.cjs');
  const fixture = { chunks: [{ reelId: 'r', startTime: 0, endTime: 10 }, { reelId: 'r', startTime: 8, endTime: 20 }, { reelId: 'r', startTime: 30, endTime: 40 }, { reelId: 'x', startTime: 50, endTime: 60 }], scenes: [{ reelId: 'r', startTime: 90, endTime: 90 }] };
  const moved = moveCitation(fixture, [cite(0, 10)], 'salt');
  assert.deepEqual([moved.citations[0].startTime, moved.citations[0].endTime], [30, 40]);
  assert.deepEqual(moveCitation(fixture, [cite(0, 10)], 'salt'), moved);
  assert.equal(moveCitation(fixture, [cite(0, 100)], 'salt'), null);
});

test('juror agreement: item-level differences, exact and pass/fail agreement, kappa from eval/stats', () => {
  const { agreement, agreementMarkdown, jurorSettings } = require('./compare.cjs');
  const item = (juror, caseId, score, pass) => ({ juror, caseId, score, pass, faithfulness: score, recall: score });
  const cases = ['1', '2', '3', '4'];
  const items = [...cases.map((c, i) => item('a', c, [1, 1, 0.2, 0.2][i], i < 2)), ...cases.map((c, i) => item('b', c, [1, 0.2, 0.2, 1][i], [true, false, false, true][i]))];
  const [r] = agreement(['a', 'b'], cases, items);
  near(r.absDiff.score.meanAbsDiff, 0.4); // both jurors average 0.6, yet they differ by 0.4 per item
  assert.deepEqual([r.exactScoreAgreement, r.passAgreement], [2, 2]);
  near(r.kappa.kappa, 0);
  assert.match(agreementMarkdown([r]), /Cohen's kappa on pass\/fail 0\.000/);
  assert.deepEqual(jurorSettings({ id: 'codex:x', family: 'openai', effort: 'low' }), { family: 'openai', effort: 'low', temperature: 'cannot be set or verified', modelVersionVerified: false });
  assert.equal(jurorSettings({ id: `claude:${J.SETTINGS.judge.model}`, family: 'anthropic' }).temperature, '0, enforced');
});

test('noise headline: the paired difference leads, and every measure where Judge v2 is worse is listed', () => {
  const R = require('./noise_report.cjs');
  const stat = (sd, mad, flip) => ({ sd, mad, flip });
  const v2 = new Map([['x', stat(0.2, 0.01, true)], ['y', stat(0, 0, false)]]);
  const old = new Map([['x', stat(0.05, 0.05, false)], ['y', stat(0.05, 0.05, false)]]);
  const c = R.pairedMeasures(v2, old);
  near(c.mad.diff, -0.045);
  near(c.rmsSd.diff, Math.sqrt(0.02) - 0.05);
  near(c.flipRate.diff, 0.5);
  assert.deepEqual(R.worseThan({ 'Judge v2 minus old': c }).map((w) => w.measure), ['RMS SD', 'pass/fail flip rate']);
  const md = R.headline({ comparisons: { 'fixed answers: Judge v2 (with re-judging) minus old': c } }, { oldJudge: 'old-m', judge: 'new-m' });
  assert.match(md, /^# Judge noise[^\n]*\n\n\*\*Paired difference[^\n]*-0\.045/);
  assert.match(md, /No control row was run, so this is a limitation/);
  assert.match(md, /pass\/fail flip rate, fixed answers/);
  assert.doesNotMatch(md, /0\.078/);
});

test('the control row adds the old prompts on the v2 model to the fixed answers only', () => {
  const { kindsFor } = require('./noise.cjs');
  assert.deepEqual(kindsFor('fixed', true), ['old', 'v2', 'oldctl']);
  assert.deepEqual(kindsFor('gen:t0:rep1', true), ['old', 'v2']);
  assert.deepEqual(kindsFor('fixed', false), ['old', 'v2']);
});

test('Langfuse noise push: one score per judgement and kind, new names, frozen nuggets only', () => {
  const P = require('./push_langfuse.cjs');
  const manifest = { flags: { judgeVersion: 'judge-v2.4', nuggets: { status: 'frozen', hash: 'h' } } };
  const items = [
    { kind: 'v2', label: 'fixed', rep: 1, caseId: 'c', score: 0.8, samples: [{ faithfulness: 1, recall: 0.5 }, { faithfulness: 0.5, recall: 0.5 }] },
    { kind: 'v2', label: 'fixed', rep: 2, caseId: 'c', score: 0.8, samples: [{ faithfulness: 1, recall: 0.5 }] },
    { kind: 'old', label: 'fixed', rep: 1, caseId: 'c', score: 0.6 },
    { kind: 'oldctl', label: 'fixed', rep: 1, caseId: 'c', score: 0.7 },
  ];
  const scores = P.noiseScoresOf(manifest, items, 'n1');
  assert.equal(scores.length, 3 + 3 + 1 + 1);
  assert.equal(new Set(scores.map((s) => s.id)).size, scores.length);
  assert.equal(scores.find((s) => s.name === 'judge_v2_4_noise_claim_faithfulness' && s.metadata.rep === 1).value, 0.75);
  assert.ok(scores.every((s) => !/jury|^judge_v2_4_(combined|claim|nugget)/.test(s.name)));
  assert.throws(() => P.noiseScoresOf({ flags: { judgeVersion: 'judge-v2.4', nuggets: { status: 'draft' } } }, items, 'n1'), /not frozen/);
});

test('Langfuse push: new configs once, numbers only, judge-free values once per case, draft nuggets refused', async () => {
  const P = require('./push_langfuse.cjs');
  const manifest = { flags: { judgeVersion: 'judge-v2.4', nuggets: { status: 'frozen', hash: 'h' } } };
  const items = ['a', 'b'].map((juror) => ({ caseId: 'c', juror, score: 0.5, faithfulness: 1, recall: null, goldOverlapShare: 1, bestGoldIou: 0.5 }));
  const scores = P.scoresOf(manifest, items, 'r1');
  assert.equal(scores.length, 2 * 2 + 2); // combined and faithfulness per juror, the two code metrics once
  assert.deepEqual(scores.map((s) => s.id), P.scoresOf(manifest, items, 'r1').map((s) => s.id));
  assert.deepEqual(Object.keys(scores[0].metadata).sort(), ['caseId', 'juror', 'nuggetHash', 'run']);
  assert.throws(() => P.scoresOf({ flags: { judgeVersion: 'judge-v2.4', nuggets: { status: 'draft' } } }, items, 'r1'), /not frozen/);
  assert.throws(() => P.scoresOf({ flags: { judgeVersion: 'judge-v2.3' } }, items, 'r1'), /judge-v2.4/);
  const calls = [];
  const result = await P.push(scores, async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === 'GET') return { data: [{ name: 'judge_v2_4_combined', id: 'existing' }], meta: { totalPages: 1 } };
    return { id: `new-${body.name}` };
  });
  assert.equal(result.configsCreated.length, 3);
  const written = calls.filter((c) => c.url === '/api/public/scores');
  assert.equal(written.length, scores.length);
  assert.equal(written.find((c) => c.body.name === 'judge_v2_4_combined').body.configId, 'existing');
  await assert.rejects(async () => P.httpRequest({})('GET', '/x'), /are required/);
  await assert.rejects(P.httpRequest({ LANGFUSE_BASE_URL: 'http://x', LANGFUSE_PUBLIC_KEY: 'p', LANGFUSE_SECRET_KEY: 'top-secret' }, async () => ({ ok: false, status: 401 }))('GET', '/api/public/score-configs?page=1'),
    (e) => e.message === 'Langfuse GET /api/public/score-configs answered 401');
});
