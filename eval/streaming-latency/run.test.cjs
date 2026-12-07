'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { contextAround } = require('./run.cjs');

const segs = Array.from({ length: 50 }, (_, i) => ({ startSec: i * 5, endSec: i * 5 + 5, text: `w${i}a w${i}b w${i}c w${i}d` }));
test('context is centred on the gold interval and cut to the word budget', () => {
  const c = contextAround(segs, { startSec: 100, endSec: 110 }, 40);
  assert.equal(c.text.split(' ').length, 40);
  assert.match(c.text, /w21a/);
});
test('budget larger than the video returns the whole transcript', () => {
  const c = contextAround(segs, { startSec: 0, endSec: 5 }, 100000);
  assert.equal(c.text.split(' ').length, 200);
});
