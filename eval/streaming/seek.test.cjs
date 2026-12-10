const test = require('node:test');
const assert = require('node:assert');
const { sample, parseTime, segmentsFrom, locate, summarize } = require('./seek.cjs');
const PL = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.000,\na0.ts\n#EXTINF:4.000,\na1.ts\n#EXTINF:2.500,\na2.ts\n#EXT-X-ENDLIST\n';
test('segments and seek landing', () => {
  const s = segmentsFrom(PL);
  assert.deepStrictEqual(s.map((x) => x.start), [0, 4, 8]);
  assert.deepStrictEqual(locate(s, 5.25), { index: 1, boundary: 4, segmentSeconds: 4, offset: 1.25 });
  assert.strictEqual(locate(s, 8).boundary, 8);
  assert.strictEqual(locate(s, 10.5), null);
  assert.throws(() => segmentsFrom('#EXTM3U'));
});
test('time parsing and deterministic sample', () => {
  assert.strictEqual(parseTime('01:02:03'), 3723);
  assert.strictEqual(parseTime(12.5), 12.5);
  const cs = Array.from({ length: 30 }, (_, i) => ({ reelId: `00000000-0000-4000-8000-00000000000${i % 7}`, start: i, caseId: 'c' }));
  assert.deepStrictEqual(sample(cs, 10), sample([...cs].reverse(), 10));
  assert.strictEqual(sample(cs, 10).length, 10);
});
test('summary', () => {
  const r = summarize([{ offset: 0.5, segmentSeconds: 2 }, { offset: 1.5, segmentSeconds: 2 }, { offset: 3, segmentSeconds: 4 }]);
  assert.strictEqual(r.offsetSeconds.p50, 1.5);
  assert.strictEqual(r.n, 3);
  assert.ok(Math.abs(r.shareOffsetOverOneSecond - 2 / 3) < 1e-9);
});
