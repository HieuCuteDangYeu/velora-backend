const assert = require('node:assert/strict');
const { rng, shuffle, quantile, wilson, tokens, wer, longestRun } = require('./compare.cjs');

// quantile and wilson match known values
assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
assert.equal(quantile([], 0.5), null);
assert.ok(Math.abs(quantile([1, 2, 3, 4], 0.5) - 2.5) < 1e-9);
const [lo, hi] = wilson(10, 10);
assert.ok(Math.abs(lo - 0.7224) < 1e-3 && hi === 1);
assert.deepEqual(wilson(0, 0), [null, null]);

// tokens: case, punctuation, unicode
assert.deepEqual(tokens('Hello, World! Đây là…'), ['hello', 'world', 'đây', 'là']);

// wer: identical = 0, one substitution in 20 words = 0.05, short reference = null
const ref = Array.from({ length: 20 }, (_, i) => `w${i}`);
assert.equal(wer(ref, ref), 0);
assert.equal(wer(ref, [...ref.slice(0, 19), 'x']), 0.05);
assert.equal(wer(ref, ref.slice(0, 10)), 0.5); // 10 deletions
assert.equal(wer(['a', 'b'], ['a', 'b']), null);

// longest run of one repeated token (hallucination loops)
assert.equal(longestRun(['a', 'b', 'b', 'b', 'c']), 3);
assert.equal(longestRun([]), 0);

// the seeded shuffle is reproducible and a permutation
const a = shuffle([1, 2, 3, 4, 5, 6], rng(5)), b = shuffle([1, 2, 3, 4, 5, 6], rng(5));
assert.deepEqual(a, b);
assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5, 6]);
console.log('compare.test.cjs ok');
