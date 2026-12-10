const test = require('node:test');
const assert = require('node:assert');
const { ours } = require('./cleanup.cjs');
const U = '11111111-1111-4111-8111-111111111111';
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
test('only titled, tagged, user-owned reels are ours', () => {
  const rows = [
    { id: id(1), title: '[paper-test] shortLane abc', tags: ['paper-test'], userId: U },
    { id: id(2), title: '[paper-test] shortLane abc', tags: ['other'], userId: U },
    { id: id(3), title: '[paper-test] x', tags: ['paper-test'], userId: 'someone-else' },
    { id: id(4), title: 'My [paper-test] reel', tags: ['paper-test'], userId: U },
    { id: 'not-a-uuid', title: '[paper-test] x', tags: ['paper-test'], userId: U },
  ];
  assert.deepStrictEqual(ours(rows, U).map((r) => r.id), [id(1)]);
});
