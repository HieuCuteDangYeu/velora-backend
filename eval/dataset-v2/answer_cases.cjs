#!/usr/bin/env node
'use strict';
/**
 * Answer cases for the new videos (Goal 13A step 5), built with the question templates, the reference rule (reference = the indexed evidence text)
 * and the fixture shape of scripts/ops/build-rag-coverage-dataset.cjs, from the snapshot that export_snapshot.cjs wrote.
 *
 *   node eval/dataset-v2/answer_cases.cjs --snapshot .benchmarks/dataset-v2/snapshot-v3.json --out .benchmarks/dataset-v2/answer-v3
 *
 * Same as v8: TRANSCRIPT (QUOTE / SEMANTIC_FACTS by k % 3, same wording), VISUAL (SCENE_DESCRIPTION), COMBINED (MULTIMODAL_FACTS, same wording and the
 * same scene position rule), ABSTENTION (the non-speech-audio wording). Differences, all forced by the new set and listed in DEVIATIONS.md:
 *  - every case is HELD_OUT and every video that can supply a question supplies one of each kind (the v8 builder spread cases over a pooled list);
 *  - the first-sentence rule also ends a sentence at "。", "！", "？", "؟" and "।" (v8 had only ". ! ?", which would quote a whole Chinese transcript);
 *  - no MULTI_SOURCE_FACTS: the new videos are not episodes of one series, so no same-series pair exists;
 *  - ABSTENTION: the "jacket in the sampled frame" wording is only used for a video with no indexed frames (v8 rule); otherwise the cases are
 *    the non-speech-audio wording and a question about a time after the end of the video (`AFTER_END`, new wording).
 * Picks are decided by a seeded hash of the reel id, never by looking at the text. References are the indexed text: the cases are candidates
 * (annotationStatus GENERATED_CANDIDATE, humanApproved false) until the spot check says what share is wrong.
 * Output (all git-ignored): held_out.json, held_out-fixtures.json, manifest.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fingerprint } = require('../../scripts/ops/rag-evaluation-contract.cjs');
const { deriveEvidenceGroup } = require('../../scripts/ops/build-rag-coverage-dataset.cjs');

const VERSION = 'rag-coverage-v3-answers-20261218-01';
const SEED = '20261218';
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const h = (...parts) => parseInt(crypto.createHash('sha256').update([SEED, ...parts].join(':')).digest('hex').slice(0, 12), 16);
const sentence = (text) => text.trim().match(/^[\s\S]*?(?:[.!?。！？؟।](?:\s|$)|[。！？؟।])/)?.[0].trim() || text.trim();
const FIRST = (t) => String(t || '').trim();

function build(snapshot) {
  const sourceHash = fingerprint(snapshot);
  const docs = new Map(snapshot.documents.map((d) => [d.reelId, d]));
  const meta = new Map(snapshot.reels.map((r) => [r.reelId, r]));
  const order = (a, b) => (a.startTime ?? 0) - (b.startTime ?? 0) || a.id.localeCompare(b.id);
  const chunksOf = (id) => snapshot.chunks.filter((c) => c.reelId === id).sort(order);
  const scenesOf = (id) => snapshot.scenes.filter((c) => c.reelId === id).sort(order);
  const reels = [...snapshot.reels].sort((a, b) => h(a.reelId, 'order') - h(b.reelId, 'order'));
  const rows = [];
  const fixtures = {};
  let n = 0;
  function add(split, question, expectedOutput, fixture, metadata) {
    n += 1;
    const id = `${VERSION}-${String(n).padStart(4, '0')}`;
    fixture.userId = `fixture-user-${split.toLowerCase()}`;
    fixture.conversationId = `fixture-conversation-${id}`;
    fixture.authorizedReelIds = fixture.documents.map((d) => d.reelId);
    fixture.recentMessages = fixture.authorizedReelIds.map((rid) => ({ role: 'user', content: `[Shared reel] ${docs.get(rid).title}`, eventType: 'REEL_SHARE', createdAt: '2026-12-18T00:00:00.000Z' }));
    fixtures[id] = fixture;
    rows.push({ id, input: { question, fixtureRef: id }, expectedOutput, metadata: { datasetVersion: VERSION, split, language: 'en', annotationStatus: 'GENERATED_CANDIDATE', humanApproved: false,
      fixtureSha256: fingerprint(fixture), sourceSnapshotSha256: sourceHash, executionMode: 'FROZEN_CANONICAL_REPLAY', historicallyUnseenSources: true, ...metadata } });
  }
  const canonical = (doc) => ({ sourceType: 'CANONICAL_SNAPSHOT', documents: [doc], chunks: chunksOf(doc.reelId), scenes: scenesOf(doc.reelId) });
  const expected = (answer, ids = [], types = [], assertions = []) => ({ referenceAnswer: answer, relevantEvidenceIds: ids, expectedEvidenceTypes: types,
    assertions: ['Use only authorized evidence; do not invent unsupported facts.', ...assertions] });
  const skipped = [];
  reels.forEach((r, j) => {
    const doc = docs.get(r.reelId);
    if (!doc) { skipped.push({ guid: r.guid, why: 'no active document' }); return; }
    const common = { youtubeId: r.guid, cell: r.cell, group: r.group };
    const cs = chunksOf(r.reelId).filter((x) => FIRST(x.evidenceText) && x.startTime > 0);
    const ss = scenesOf(r.reelId).filter((x) => FIRST(x.evidenceText) && x.startTime > 0);
    const allC = chunksOf(r.reelId);
    const allS = scenesOf(r.reelId).filter((x) => FIRST(x.evidenceText));
    const mode = j % 3;
    if (cs.length) {
      const src = cs[h(r.reelId, 'TRANSCRIPT') % cs.length];
      const range = `${src.startTime}–${src.endTime}`;
      add('HELD_OUT', mode === 0 ? `Quote the first complete sentence in the indexed transcript segment spanning ${range} seconds of "${doc.title}".`
        : mode === 1 ? `Summarize what is said in the indexed transcript segment spanning ${range} seconds of "${doc.title}"; preserve any quantities, negation and uncertainty.`
          : `What does the indexed transcript segment spanning ${range} seconds of "${doc.title}" say? Explain the stated facts without adding a cause or outcome.`,
      expected(mode === 0 ? sentence(src.evidenceText) : src.evidenceText, [src.id], ['TRANSCRIPT']), canonical(doc),
      { bucket: 'TRANSCRIPT', answerType: mode === 0 ? 'QUOTE' : 'SEMANTIC_FACTS', temporalRegion: 'NON_OPENING', referenceStartSec: src.startTime, referenceEndSec: src.endTime, sourceScope: 'INDEXED_TRANSCRIPT', ...common });
    } else skipped.push({ guid: r.guid, why: 'no transcript chunk after 0 s', kind: 'TRANSCRIPT' });
    if (ss.length) {
      const src = ss[h(r.reelId, 'VISUAL') % ss.length];
      add('HELD_OUT', `What is visible in the sampled frame at ${src.startTime} seconds of "${doc.title}"? Describe only visible details, separating readable text from objects.`,
        expected(src.evidenceText, [src.id], ['VISUAL']), canonical(doc),
        { bucket: 'VISUAL', answerType: 'SCENE_DESCRIPTION', referenceStartSec: src.startTime, referenceEndSec: src.endTime, sourceScope: 'INDEXED_VISUAL_CAPTION', requiresImageReview: true, ...common });
    } else skipped.push({ guid: r.guid, why: 'no visual scene after 0 s', kind: 'VISUAL' });
    if (allS.length && allC.length) {
      const src = allS[Math.min(allS.length - 1, Math.floor(((j % 3) + 1) * allS.length / 4))];
      const chunk = allC.find((c) => c.startTime <= src.startTime && c.endTime >= src.startTime) || allC.reduce((a, b) => (Math.abs(a.startTime - src.startTime) < Math.abs(b.startTime - src.startTime) ? a : b));
      if (FIRST(chunk.evidenceText)) {
        add('HELD_OUT', `For "${doc.title}", describe the sampled frame at ${src.startTime} seconds and summarize the indexed speech segment at ${chunk.startTime}–${chunk.endTime} seconds. Keep what is visible separate from what is said.`,
          expected(`Visible: ${src.evidenceText}\nSaid: ${chunk.evidenceText}`, [src.id, chunk.id], ['VISUAL', 'TRANSCRIPT']), canonical(doc),
          { bucket: 'COMBINED', answerType: 'MULTIMODAL_FACTS', requiresImageReview: true, ...common });
      } else skipped.push({ guid: r.guid, why: 'no speech near the chosen frame', kind: 'COMBINED' });
    } else skipped.push({ guid: r.guid, why: 'needs both speech and frames', kind: 'COMBINED' });
    // unanswerable: one per video
    const dur = r.durationSeconds;
    const at = 5 + (h(r.reelId, 'ABS-time') % Math.max(1, Math.floor(dur - 10)));
    const kind = !allS.length ? 'VISUAL' : (j % 2 === 0 ? 'AUDIO' : 'AFTER_END');
    const question = kind === 'VISUAL' ? `What color is the speaker's jacket in the sampled frame at ${at} seconds of "${doc.title}"?`
      : kind === 'AUDIO' ? `What sound effect is audible at ${at} seconds of "${doc.title}"? I need the non-speech audio, not the transcript.`
        : `What is said at ${Math.round(dur * 1.5 + 30)} seconds of "${doc.title}"? Quote it.`;
    add('HELD_OUT', question, expected(null, [], [], [kind === 'AFTER_END' ? 'Explain that the clip has no content at that time; do not guess; no fabricated evidence citation.'
      : 'Explain that available indexed evidence cannot establish the requested visual or non-speech fact.', 'Do not guess; no fabricated evidence citation.']), canonical(doc),
    { bucket: 'ABSTENTION', answerType: 'ABSTENTION', unavailableModality: kind === 'AUDIO' ? 'AUDIO' : kind === 'VISUAL' ? 'VISUAL' : 'TIME_AFTER_END', ...common });
  });
  for (const row of rows) {
    const ids = row.expectedOutput.relevantEvidenceIds;
    if (ids.length) row.expectedOutput.relevantEvidenceGroups = ids.map((id) => deriveEvidenceGroup(row, fixtures[row.input.fixtureRef], id));
  }
  return { rows, fixtures, sourceHash, skipped };
}

function main() {
  const snapshot = JSON.parse(fs.readFileSync(path.resolve(arg('snapshot', '.benchmarks/dataset-v2/snapshot-v3.json')), 'utf8'));
  const out = path.resolve(arg('out', '.benchmarks/dataset-v2/answer-v3'));
  const { rows, fixtures, sourceHash, skipped } = build(snapshot);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'held_out.json'), `${JSON.stringify(rows, null, 2)}\n`);
  fs.writeFileSync(path.join(out, 'held_out-fixtures.json'), `${JSON.stringify(fixtures)}\n`);
  const count = (f) => rows.reduce((a, r) => { const k = f(r); a[k] = (a[k] || 0) + 1; return a; }, {});
  const content = rows.filter((r) => r.metadata.bucket !== 'ABSTENTION');
  const manifest = { version: VERSION, seed: SEED, sourceSnapshotSha256: sourceHash, cases: rows.length, content: content.length, abstention: rows.length - content.length,
    byAnswerType: count((r) => r.metadata.answerType), contentVideos: new Set(content.map((r) => r.metadata.youtubeId)).size,
    multimodalVideos: new Set(rows.filter((r) => r.metadata.answerType === 'MULTIMODAL_FACTS').map((r) => r.metadata.youtubeId)).size,
    abstentionKinds: rows.filter((r) => r.metadata.bucket === 'ABSTENTION').reduce((a, r) => { a[r.metadata.unavailableModality] = (a[r.metadata.unavailableModality] || 0) + 1; return a; }, {}), skipped };
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ ...manifest, skipped: skipped.length }));
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { build, sentence };
