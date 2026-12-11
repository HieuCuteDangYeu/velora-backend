const test = require('node:test');
const assert = require('node:assert');
const { ours, mediaFolder } = require('./cleanup.cjs');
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

test('the media folder is only given for an upload of the test user', () => {
  const user = '11111111-1111-1111-1111-111111111111', file = '22222222-2222-2222-2222-222222222222';
  assert.equal(mediaFolder(`reels/${user}/${file}.mp4`, user), `reels/${user}/${file}/`);
  assert.equal(mediaFolder(`reels/${file}/${file}.mp4`, user), null);
  assert.equal(mediaFolder(`reels/${user}/`, user), null);
  assert.equal(mediaFolder(`reels/${user}/${file}/master.m3u8`, user), null);
  assert.equal(mediaFolder(undefined, user), null);
  assert.equal(mediaFolder(`reels/${user}/${file}.mp4`, ''), null);
});
