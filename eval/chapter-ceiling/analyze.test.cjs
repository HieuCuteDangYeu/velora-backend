'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('./analyze.cjs');

const sc = (correct) => ({ correct, summaryCorrect: correct, factual: correct });
test('paired contrast skips rows unjudged in either run and reports n', () => {
  const mk = (id, video, a, b) => ({ id, result: { video, scores: { pipeline_llama: a === undefined ? { correct: undefined, summaryCorrect: undefined, factual: undefined } : sc(a), whisper_llama: sc(b) } } });
  const s = summarize([mk(1, 'a', 1, 0), mk(2, 'a', undefined, 1), mk(3, 'b', 1, 1), mk(4, 'b', 0, 1)], { boot: 100, seed: 1 });
  const c = s.contrasts[0].metrics.correct;
  assert.equal(c.n, 3);
  assert.equal(c.value, 0);
  assert.equal(s.conditions.pipeline_llama.correct.n, 3);
});
