'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const collect = require('./collect.cjs');
const h = require('../lib/run-harness.cjs');

const row = (id, fixtureId, split, extra = {}) => ({
  id, question: `question ${id}`, questionLanguage: 'en', crossLingual: false, type: 'detail', fixtureId, gold: { startSec: 10, endSec: 30 },
  split, status: 'REVIEWED', review: { verdict: 'answered' }, stratum: { durationBand: '10-30min' }, ...extra,
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collect-'));
  const cases = path.join(dir, 'cases.jsonl');
  const rows = [row('a1', 'fx-a', 'dev'), row('a2', 'fx-a', 'dev', { review: { verdict: 'partly' } }), row('b1', 'fx-b', 'dev'), row('h1', 'fx-h', 'heldout')];
  fs.writeFileSync(cases, rows.map((r) => JSON.stringify(r)).join('\n'));
  const mapFile = path.join(dir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ entries: { 'fx-a': [{ success: true, reelId: 'reel-a' }], 'fx-b': [{ success: true, reelId: 'reel-b' }], 'fx-h': [{ success: true, reelId: 'reel-h' }] } }));
  return { dir, cases, mapFile };
}

function fakeDeps({ hits, calls }) {
  const client = () => ({
    connect: async () => {}, close: async () => {},
    send: (pattern, data) => ({ pipe: () => { calls.push({ pattern, data }); return Promise.resolve(pattern === 'ai.generate_embedding' ? { embedding: { values: [0.1, 0.2], model: 'm', version: 'v' } } : pattern === 'ai.rerank_texts' ? { scores: data.texts.map((_, i) => 1 - i / 100) } : hits(data)); } }),
  });
  return { client, firstValueFrom: (x) => x, timeout: () => null };
}

const goodHits = () => [
  { id: 'c1', reelId: 'reel-a', startTime: 10, endTime: 20, vectorRank: 1, vectorDistance: 0.1, keywordRank: 2, keywordScore: 0.4, evidenceText: 'one', indexVersion: 'iv' },
  { id: 'c2', reelId: 'reel-b', startTime: 0, endTime: 5, vectorRank: 2, vectorDistance: 0.3, keywordRank: 1, keywordScore: 0.9, evidenceText: 'two', indexVersion: 'iv' },
];
const common = (s, extra = {}) => ({ cases: s.cases, 'reel-map': s.mapFile, 'results-root': path.join(s.dir, 'out'), 'git-commit': 'f'.repeat(40), 'delay-ms': '0', 'retry-delay-ms': '1', ...extra });

test('held-out rows are read only with --split heldout and --final-heldout together, and the manifest says so', async () => {
  const s = setup();
  await assert.rejects(() => collect.runSearch(common(s, { scopes: 'reel', split: 'heldout' }), fakeDeps({ hits: goodHits, calls: [] })), /refusing to read held-out rows/);
  const calls = [];
  const res = await collect.runSearch(common(s, { scopes: 'reel', split: 'heldout', 'final-heldout': true }), fakeDeps({ hits: goodHits, calls }));
  assert.equal(res.status, 'complete');
  assert.ok(calls.some((c) => JSON.stringify(c.data).includes('question h1')));
  assert.ok(!calls.some((c) => JSON.stringify(c.data).includes('question a1')));
  const m = JSON.parse(fs.readFileSync(path.join(res.dir, 'manifest.json'), 'utf8'));
  assert.equal(m.flags.split, 'heldout');
  assert.equal(m.flags.finalHeldout, true);
});

test('search collects one pool per dev question and scope, asks for branch scores, and never reads held-out rows', async () => {
  const s = setup();
  const calls = [];
  const res = await collect.runSearch(common(s, { scopes: 'reel,whole' }), fakeDeps({ hits: goodHits, calls }));
  // dev + answered: a1 and b1 (a2 is "partly", h1 is held out) x 2 scopes
  assert.equal(res.status, 'complete');
  assert.equal(res.expected, 4);
  const searches = calls.filter((c) => c.pattern === 'index.search_chunks');
  assert.equal(searches.length, 4);
  for (const { data } of searches) {
    assert.equal(data.includeBranchScores, true);
    assert.equal(data.candidateLimit, 100);
    assert.equal(data.limit, 100);
    assert.ok(data.queryText && data.queryEmbedding);
    assert.equal(data.queryTags, undefined);
  }
  assert.ok(!calls.some((c) => JSON.stringify(c.data).includes('question h1')), 'held-out question was sent');
  assert.deepEqual(searches.filter((c) => c.data.filters).map((c) => c.data.filters.reelIds), [['reel-a'], ['reel-b']]);
  // embeddings are computed once per question, not per scope
  assert.equal(calls.filter((c) => c.pattern === 'ai.generate_embedding').length, 2);

  const m = JSON.parse(fs.readFileSync(path.join(res.dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(h.validateManifest(m), []);
  assert.equal(m.flags.split, 'dev');
  const item = JSON.parse(fs.readFileSync(path.join(res.dir, 'items', `${h.itemKey('a1|reel')}.json`), 'utf8'));
  assert.equal(item.result.datasetSplit, 'dev');
  assert.equal(item.result.goldReelId, 'reel-a');
  assert.deepEqual(item.result.candidates[0], { id: 'c1', reelId: 'reel-a', startTime: 10, endTime: 20, vectorRank: 1, vectorDistance: 0.1, keywordRank: 2, keywordScore: 0.4, tagRank: null, tagScore: null });
  assert.ok(fs.existsSync(path.join(res.dir, 'texts', `${h.itemKey('a1|reel')}.json`)));
});

test('a rerun in the same directory skips finished items and does not search again', async () => {
  const s = setup();
  const first = await collect.runSearch(common(s, { scopes: 'reel' }), fakeDeps({ hits: goodHits, calls: [] }));
  const calls = [];
  const second = await collect.runSearch(common(s, { scopes: 'reel', resume: first.dir }), fakeDeps({ hits: goodHits, calls }));
  assert.equal(calls.filter((c) => c.pattern === 'index.search_chunks').length, 0);
  assert.equal(second.skipped, 2);
  assert.equal(second.status, 'complete');
});

test('an indexer that returns no branch scores fails the item loudly instead of producing a wrong pool', async () => {
  const s = setup();
  const noScores = () => goodHits().map(({ keywordScore, ...rest }) => rest);
  const res = await collect.runSearch(common(s, { scopes: 'reel' }), fakeDeps({ hits: noScores, calls: [] }));
  assert.equal(res.status, 'partial');
  assert.equal(res.done, 0);
  const errors = fs.readFileSync(path.join(res.dir, 'errors.jsonl'), 'utf8');
  assert.match(errors, /does not support includeBranchScores/);
});

test('rerank scores only what the analyzer asked for, in batches of 12, and resumes', async () => {
  const s = setup();
  const res = await collect.runSearch(common(s, { scopes: 'reel' }), fakeDeps({ hits: goodHits, calls: [] }));
  const ids = Array.from({ length: 30 }, (_, i) => `x${i}`);
  const key = h.itemKey('a1|reel');
  const tf = path.join(res.dir, 'texts', `${key}.json`);
  const t = JSON.parse(fs.readFileSync(tf, 'utf8'));
  t.texts = Object.fromEntries(ids.map((id) => [id, `text ${id}`]));
  fs.writeFileSync(tf, JSON.stringify(t));
  fs.writeFileSync(path.join(res.dir, 'needed_rerank.json'), JSON.stringify({ 'a1|reel': ids }));
  const calls = [];
  const out = await collect.runRerank({ run: res.dir, 'delay-ms': '0', 'retry-delay-ms': '1' }, fakeDeps({ hits: goodHits, calls }));
  assert.deepEqual([out.done, out.failed, out.scored], [1, 0, 30]);
  assert.deepEqual(calls.filter((c) => c.pattern === 'ai.rerank_texts').map((c) => c.data.texts.length), [12, 12, 6]);
  const saved = JSON.parse(fs.readFileSync(path.join(res.dir, 'rerank', `${key}.json`), 'utf8'));
  assert.equal(Object.keys(saved.scores).length, 30);
  const again = [];
  const out2 = await collect.runRerank({ run: res.dir, 'delay-ms': '0' }, fakeDeps({ hits: goodHits, calls: again }));
  assert.equal(again.length, 0);
  assert.equal(out2.done, 1);
});

test('a candidate whose text was not stored is reported as failed, never scored blindly', async () => {
  const s = setup();
  const res = await collect.runSearch(common(s, { scopes: 'reel' }), fakeDeps({ hits: goodHits, calls: [] }));
  fs.writeFileSync(path.join(res.dir, 'needed_rerank.json'), JSON.stringify({ 'a1|reel': ['c1', 'ghost'] }));
  const out = await collect.runRerank({ run: res.dir, 'delay-ms': '0' }, fakeDeps({ hits: goodHits, calls: [] }));
  assert.equal(out.failed, 1);
  assert.equal(fs.existsSync(path.join(res.dir, 'rerank', `${h.itemKey('a1|reel')}.json`)), false);
});

test('without the new options the request is the old one: question as query text, no keywordQueryMode', async () => {
  const s = setup();
  const calls = [];
  const res = await collect.runSearch(common(s, { scopes: 'reel' }), fakeDeps({ hits: goodHits, calls }));
  for (const { data } of calls.filter((c) => c.pattern === 'index.search_chunks')) {
    assert.match(data.queryText, /^question /);
    assert.ok(!('fusion' in data));
  }
  const m = JSON.parse(fs.readFileSync(path.join(res.dir, 'manifest.json'), 'utf8'));
  assert.equal(m.flags.keywordQueryMode, 'all_words');
  assert.equal(m.flags.querySource, 'question');
});

test('a query source replaces the question for the rows it lists (embedding, keyword text, rerank text) and is recorded', async () => {
  const s = setup();
  const src = path.join(s.dir, 'queries.json');
  fs.writeFileSync(src, JSON.stringify({ a1: 'rewritten a1', zz: { queries: ['unused', 'x'] } }));
  const calls = [];
  const res = await collect.runSearch(common(s, { scopes: 'reel', 'query-source': src }), fakeDeps({ hits: goodHits, calls }));
  const emb = calls.filter((c) => c.pattern === 'ai.generate_embedding').map((c) => c.data.text).sort();
  assert.deepEqual(emb, ['question b1', 'rewritten a1']);
  const sent = calls.filter((c) => c.pattern === 'index.search_chunks').map((c) => c.data.queryText).sort();
  assert.deepEqual(sent, ['question b1', 'rewritten a1']);
  const item = JSON.parse(fs.readFileSync(path.join(res.dir, 'items', `${h.itemKey('a1|reel')}.json`), 'utf8'));
  assert.deepEqual([item.result.question, item.result.queryText, item.result.queryFrom], ['question a1', 'rewritten a1', 'production']);
  const other = JSON.parse(fs.readFileSync(path.join(res.dir, 'items', `${h.itemKey('b1|reel')}.json`), 'utf8'));
  assert.equal(other.result.queryFrom, 'question');
  assert.equal(JSON.parse(fs.readFileSync(path.join(res.dir, 'texts', `${h.itemKey('a1|reel')}.json`), 'utf8')).question, 'rewritten a1');
  const m = JSON.parse(fs.readFileSync(path.join(res.dir, 'manifest.json'), 'utf8'));
  assert.deepEqual([m.flags.querySource.rowsWithProductionQuery, m.flags.querySource.rows], [1, 2]);
  assert.match(m.flags.querySource.sha256, /^[0-9a-f]{64}$/);
});

test('--keyword-mode any_words is sent to the index; an unknown mode or an empty query entry is refused', async () => {
  const s = setup();
  const calls = [];
  const res = await collect.runSearch(common(s, { scopes: 'reel', 'keyword-mode': 'any_words' }), fakeDeps({ hits: goodHits, calls }));
  assert.ok(calls.filter((c) => c.pattern === 'index.search_chunks').every((c) => c.data.fusion.keywordQueryMode === 'any_words' && c.data.fusion.fusionMode === 'rrf' && c.data.fusion.rrfK === 60));
  assert.equal(JSON.parse(fs.readFileSync(path.join(res.dir, 'manifest.json'), 'utf8')).flags.keywordQueryMode, 'any_words');
  await assert.rejects(collect.runSearch(common(s, { 'keyword-mode': 'some' }), fakeDeps({ hits: goodHits, calls: [] })), /keyword-mode/);
  const bad = path.join(s.dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ a1: '  ' }));
  await assert.rejects(collect.runSearch(common(s, { 'query-source': bad }), fakeDeps({ hits: goodHits, calls: [] })), /no usable query/);
});
