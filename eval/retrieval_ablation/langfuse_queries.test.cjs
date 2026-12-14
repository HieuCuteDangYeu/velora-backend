'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extract, planFromTraces, queriesFromShadow } = require('./langfuse_queries.cjs');

const row = (id, split = 'dev') => ({ id, question: `q ${id}`, fixtureId: 'fx', gold: { startSec: 1, endSec: 2 }, split, status: 'REVIEWED', review: { verdict: 'answered' } });
const trace = (id, at, plan) => ({ id, createdAt: at, workflowMetrics: { diagnostics: { retrievalPlanActual: plan } } });
const shadow = (queryText, at, retrievalMode = 'REEL_HYBRID') => ({ queryText, createdAt: at, retrievalMode });

test('the last trace that planned a search wins; NONE plans and missing plans are skipped', () => {
  const p = planFromTraces([
    trace('t1', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID' }),
    trace('t2', '2026-12-02T00:00:00Z', { mode: 'REEL_VECTOR' }),
    trace('t3', '2026-12-03T00:00:00Z', { mode: 'NONE' }),
    trace('t4', '2026-12-04T00:00:00Z', undefined),
  ]);
  assert.deepEqual([p.traceId, p.mode], ['t2', 'REEL_VECTOR']);
  assert.equal(planFromTraces([trace('t', '2026-12-01T00:00:00Z', { mode: 'NONE' })]), null);
});

test('shadow queries are kept in time order without repeats; a missing string is counted, not used', () => {
  const r = queriesFromShadow([shadow('second', '2026-12-02T00:00:00Z'), shadow('first', '2026-12-01T00:00:00Z'), shadow('first', '2026-12-03T00:00:00Z'), shadow(undefined, '2026-12-04T00:00:00Z')]);
  assert.deepEqual([r.queries, r.redacted], [['first', 'second'], 1]);
});

test('only hybrid questions with a query string are collectable; held-out conversations are never read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfq-'));
  const cases = path.join(dir, 'c.jsonl');
  fs.writeFileSync(cases, [row('a'), row('b'), row('c'), row('d'), row('e'), row('h', 'heldout')].map((r) => JSON.stringify(r)).join('\n'));
  const run = path.join(dir, 'run.json');
  fs.writeFileSync(run, JSON.stringify({ items: ['a', 'b', 'c', 'd', 'h'].map((id) => ({ id, conversationId: `conv-${id}` })) }));
  const plans = {
    'conv-a': [trace('ta', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID' })],
    'conv-b': [trace('tb', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID' })],
    'conv-c': [trace('tc', '2026-12-01T00:00:00Z', { mode: 'REEL_VECTOR' })],
    'conv-d': [],
    'conv-h': [trace('th', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID' })],
  };
  const shadows = { 'conv-a': [shadow('what is licensing', '2026-12-01T00:00:00Z')], 'conv-c': [shadow('x', '2026-12-01T00:00:00Z', 'REEL_VECTOR')], 'conv-h': [shadow('held out', '2026-12-01T00:00:00Z')] };
  const asked = [];
  const res = await extract({ casesFile: cases, runFiles: [run], loadSessionTraces: async ([id]) => { asked.push(id); return plans[id] ?? []; }, loadShadow: async (id) => shadows[id] ?? [] });
  assert.ok(!asked.includes('conv-h'), 'a held-out conversation was read');
  assert.deepEqual(res.collect, { a: { queries: ['what is licensing'] } });
  assert.deepEqual(res.stats, { devQuestions: 5, withConversation: 4, withTrace: 3, withRetrievalPlan: 3, planHybrid: 2, planVector: 1, withQueryText: 2, shadowHybrid: 1, shadowVector: 1, redacted: 0, noTrace: 1, collectable: 1 });
});
