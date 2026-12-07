'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { clusterStat, summarize, rng } = require('./analyze.cjs');

test('rng is deterministic', () => { assert.equal(rng(1)(), rng(1)()); });

test('cluster bootstrap point estimate is the plain mean and CI brackets it', () => {
  const rows = [];
  for (let v = 0; v < 8; v += 1) for (let q = 0; q < 5; q += 1) rows.push({ video: `v${v}`, x: (v % 2) + q * 0.1 });
  const s = clusterStat(rows, (r) => r.x, { boot: 500, seed: 3 });
  assert.equal(s.videos, 8);
  assert.ok(Math.abs(s.value - rows.reduce((a, r) => a + r.x, 0) / rows.length) < 1e-12);
  assert.ok(s.lo <= s.value && s.value <= s.hi);
});

test('failure decomposition sums to 1', () => {
  const m = (recall5, reelRecall5) => ({ rr: 0, recall1: 0, recall5, recall10: 0, reelRecall5 });
  const items = [
    { id: 1, result: { video: 'a', type: 't', band: 'b', reel: m(1, 1), whole: m(1, 1) } },
    { id: 2, result: { video: 'a', type: 't', band: 'b', reel: m(1, 1), whole: m(0, 1) } },
    { id: 3, result: { video: 'b', type: 't', band: 'b', reel: m(1, 1), whole: m(0, 0) } },
  ];
  const s = summarize(items, { boot: 50, seed: 1 });
  const d = s.failureDecomposition;
  assert.ok(Math.abs(d.hit.value + d.right_reel_wrong_moment.value + d.wrong_reel.value - 1) < 1e-3);
  assert.equal(d.wrong_reel.value, 0.3333);
});
