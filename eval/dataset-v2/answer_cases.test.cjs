'use strict';
// Synthetic snapshot only: no held-out text is used here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { build, sentence } = require('./answer_cases.cjs');
const { draw, clock } = require('./spot_check_packet.cjs');

const piece = (reelId, kind, i, start, end, text) => ({ id: `reel:${reelId}:${kind}:${i}`, reelId, indexAttemptId: 'a1', indexVersion: 'reel-index-v2', startTime: start, endTime: end,
  evidenceText: text, embeddingModel: 'BAAI/bge-m3', embeddingVersion: 'bge-m3-tei-v1', embeddingDimensions: 1024 });
function snapshot() {
  const reels = ['r1', 'r2', 'r3', 'r4'].map((reelId, i) => ({ reelId, guid: `g${i}`, title: `Title ${i}`, group: 'shortLane', cell: 'c', durationSeconds: 100 }));
  const documents = reels.map((r) => ({ id: `reel:${r.reelId}`, reelId: r.reelId, title: r.title, indexAttemptId: 'a1', indexVersion: 'reel-index-v2' }));
  const chunks = [], scenes = [];
  for (const r of reels) {
    if (r.reelId !== 'r4') for (let i = 0; i < 3; i += 1) chunks.push(piece(r.reelId, 'chunk', i, 10 + i * 30, 40 + i * 30, `Sentence one of ${r.reelId} part ${i}. Sentence two.`));
    if (r.reelId !== 'r3') for (let i = 0; i < 5; i += 1) scenes.push(piece(r.reelId, 'visual', i, 5 + i * 15, 5 + i * 15, `Caption: frame ${i} of ${r.reelId}`));
  }
  return { reels, documents, chunks, scenes };
}

test('one case per kind per video that can supply it, and one unanswerable case per video', () => {
  const { rows, skipped } = build(snapshot());
  const by = (t) => rows.filter((r) => r.metadata.answerType === t || r.metadata.bucket === t);
  assert.equal(by('ABSTENTION').length, 4);
  assert.equal(by('SCENE_DESCRIPTION').length, 3); // r3 has no frames
  assert.equal(by('MULTIMODAL_FACTS').length, 2); // r3 no frames, r4 no speech
  assert.equal(rows.filter((r) => r.metadata.bucket === 'TRANSCRIPT').length, 3); // r4 has no speech
  assert.ok(skipped.length >= 3);
  assert.ok(rows.every((r) => r.metadata.split === 'HELD_OUT' && r.metadata.humanApproved === false));
});

test('a video with no frames gets the visual unanswerable wording; evidence groups point at fixture ids', () => {
  const { rows, fixtures } = build(snapshot());
  const noFrames = rows.find((r) => r.metadata.bucket === 'ABSTENTION' && r.metadata.youtubeId === 'g2');
  assert.equal(noFrames.metadata.unavailableModality, 'VISUAL');
  const quote = rows.find((r) => r.metadata.answerType === 'QUOTE' || r.metadata.answerType === 'SEMANTIC_FACTS');
  const ids = new Set(fixtures[quote.id].chunks.map((c) => c.id));
  assert.ok(quote.expectedOutput.relevantEvidenceGroups.flat().every((id) => ids.has(id)));
});

test('the build is deterministic', () => {
  assert.deepEqual(build(snapshot()).rows, build(snapshot()).rows);
});

test('first sentence ends at CJK, Arabic and Devanagari full stops too', () => {
  assert.equal(sentence('今天天气很好。我们去公园。'), '今天天气很好。');
  assert.equal(sentence('Hello there. Next.'), 'Hello there.');
  assert.equal(sentence('बहुत अच्छा। अगला'), 'बहुत अच्छा।');
});

test('draw is a seeded, stable pick; clock formats', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `x${i}`);
  assert.deepEqual(draw(ids, 5, 's', (x) => x), draw([...ids].reverse(), 5, 's', (x) => x));
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
});
