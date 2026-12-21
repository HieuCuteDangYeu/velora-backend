// Known-answer tests of the first-frame rule (node frame_rule.test.cjs).
const assert = require('assert');
const { isTargetFrame } = require('./web/frame_rule.js');

// a cold seek to 28.7 s: the frame at 28.72 counts, the one at 0.08 (before the seek landed) does not
assert.strictEqual(isTargetFrame(28.72, 28.7, true), true);
assert.strictEqual(isTargetFrame(0.08, 28.7, true), false);
// not seeking yet: nothing counts, except for a target at the start
assert.strictEqual(isTargetFrame(28.72, 28.7, false), false);
assert.strictEqual(isTargetFrame(0.08, 0, false), true);
// a warm session playing at 10.9 s, seek back to 0 s: the old frame does not count, the frame at 0.08 does
assert.strictEqual(isTargetFrame(10.9, 0, false), false);
assert.strictEqual(isTargetFrame(10.9, 0, true), false);
assert.strictEqual(isTargetFrame(0.08, 0, true), true);
// a warm session at 10.9 s, seek back to 5 s: the old frame (10.9) does not count
assert.strictEqual(isTargetFrame(10.9, 5, true), false);
assert.strictEqual(isTargetFrame(5.04, 5, true), true);
// window edges
assert.strictEqual(isTargetFrame(4.5, 5, true), true);
assert.strictEqual(isTargetFrame(4.49, 5, true), false);
assert.strictEqual(isTargetFrame(6.5, 5, true), true);
assert.strictEqual(isTargetFrame(6.51, 5, true), false);
assert.strictEqual(isTargetFrame(1, null, true), false);
console.log('frame_rule: 12 assertions passed');
