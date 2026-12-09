'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extract, planFromTraces } = require('./langfuse_queries.cjs');

const row = (id, split = 'dev', extra = {}) => ({ id, question: `q ${id}`, fixtureId: 'fx', gold: { startSec: 1, endSec: 2 }, split, status: 'REVIEWED', review: { verdict: 'answered' }, ...extra });
const trace = (id, at, plan) => ({ id, createdAt: at, workflowMetrics: { diagnostics: { retrievalPlanActual: plan } } });

test('the last trace that planned a search wins; NONE plans and missing plans are skipped', () => {
  const p = planFromTraces([
    trace('t1', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID', query: 'old', queries: ['old'] }),
    trace('t2', '2026-12-02T00:00:00Z', { mode: 'REEL_HYBRID', query: 'new one', queries: ['new one', 'second'] }),
    trace('t3', '2026-12-03T00:00:00Z', { mode: 'NONE' }),
    trace('t4', '2026-12-04T00:00:00Z', undefined),
  ]);
  assert.deepEqual([p.traceId, p.queries, p.mode, p.redacted], ['t2', ['new one', 'second'], 'REEL_HYBRID', false]);
  assert.equal(planFromTraces([trace('t', '2026-12-01T00:00:00Z', { mode: 'NONE' })]), null);
});

test('a redacted query is reported and never offered to the collector; vector plans are counted but not collectable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfq-'));
  const cases = path.join(dir, 'c.jsonl');
  fs.writeFileSync(cases, [row('a'), row('b'), row('c'), row('d'), row('e'), row('h', 'heldout')].map((r) => JSON.stringify(r)).join('\n'));
  const run = path.join(dir, 'run.json');
  fs.writeFileSync(run, JSON.stringify({ items: ['a', 'b', 'c', 'd', 'h'].map((id) => ({ id, conversationId: `conv-${id}` })) }));
  const byConv = {
    'conv-a': [trace('ta', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID', query: 'what is licensing', queries: ['what is licensing'] })],
    'conv-b': [trace('tb', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID', query: '[REDACTED]', queries: ['[REDACTED]'] })],
    'conv-c': [trace('tc', '2026-12-01T00:00:00Z', { mode: 'REEL_VECTOR', query: 'x', queries: ['x'] })],
    'conv-d': [],
    'conv-h': [trace('th', '2026-12-01T00:00:00Z', { mode: 'REEL_HYBRID', query: 'held out', queries: ['held out'] })],
  };
  const asked = [];
  const res = await extract({ casesFile: cases, runFiles: [run], loadSessionTraces: async ([id]) => { asked.push(id); return byConv[id] ?? []; } });
  assert.ok(!asked.includes('conv-h'), 'a held-out conversation was read');
  assert.deepEqual(res.collect, { a: { queries: ['what is licensing'] } });
  assert.deepEqual(res.stats, { devQuestions: 5, withConversation: 4, withTrace: 3, withRetrievalPlan: 3, hybrid: 2, vector: 1, redacted: 1, noTrace: 1, collectable: 1 });
});
