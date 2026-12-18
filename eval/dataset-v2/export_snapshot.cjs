#!/usr/bin/env node
'use strict';
/**
 * Reads the indexed rows (active documents, chunks, visual scenes) of the reels that the Goal 13A ingestion run created, with read-only SQL
 * over ssh (the access the streaming harness uses), and writes a snapshot in the shape of the v8 coverage fixtures:
 *   .benchmarks/dataset-v2/snapshot-v3.json   (git-ignored: it holds transcripts and frame descriptions)
 *
 *   node eval/dataset-v2/export_snapshot.cjs --run eval/results/freshness-v2/<ts> [--out .benchmarks/dataset-v2/snapshot-v3.json]
 *
 * The test reels are titled "[paper-test] <group> <guid8>" in production. For the questions that name the clip, the fixture carries the
 * source video's own title instead (document and chunk titles, and the title line of retrievalText), because that is what a user sharing
 * the clip would see. Nothing else is changed. Rows are exported as stored, including the index attempt and embedding identity fields.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const HOST = arg('ssh', 'velora-homelab');
const INDEXING = { container: 'microservices-boilerplate-reel-indexing-postgres-1', db: 'reel_indexing' };
const remote = (t) => `export PATH=$PATH:/usr/local/bin; docker exec -i ${t.container} sh -c 'PGAPPNAME=paper-snapshot PGOPTIONS="-c default_transaction_read_only=on" psql -U "$POSTGRES_USER" -d ${t.db} -At -F "|"'`;
const sql = (text) => execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, remote(INDEXING)], { encoding: 'utf8', input: text, timeout: 300000, maxBuffer: 1 << 28 });
const jsonRows = (query) => sql(`select row_to_json(t) from (${query}) t;`).split('\n').filter(Boolean).map((l) => JSON.parse(l));

const COMMON = ['id', '"reelId"', '"indexAttemptId"', '"indexVersion"', '"isActive"', '"userId"', 'title', 'description', '"evidenceText"', '"retrievalText"', '"derivedSummary"',
  '"sourceDurationMs"', '"sourceLengthClass"', '"sourceOrientation"', 'tags', '"embeddingProvider"', '"embeddingModel"', '"embeddingDimensions"', '"embeddingVersion"',
  '"chunkingVersion"', '"summaryVersion"', '"createdAt"', '"updatedAt"'];
const PIECE = [...COMMON, '"parentId"', 'ordinal', '"startTime"', '"endTime"', '"sourceSectionIds"', '"sourceSegmentIds"', '"sourceAudioArtifactIds"', '"evidenceHash"',
  '"retrievalHash"', '"evidenceQuality"', '"transcriptVersion"', '"sectioningVersion"', '"tokenCount"'];

function main() {
  const runDir = path.resolve(arg('run', ''));
  const out = path.resolve(arg('out', '.benchmarks/dataset-v2/snapshot-v3.json'));
  const videos = JSON.parse(fs.readFileSync('test-data/reel-integration/diverse-v3/videos.json', 'utf8'));
  const byGuid = new Map(videos.map((v) => [v.guid, v]));
  const runs = fs.readFileSync(path.join(runDir, 'freshness.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const reels = runs.filter((r) => r.reelId && r.indexCompleted !== false).map((r) => ({ reelId: r.reelId, guid: r.guid, video: byGuid.get(r.guid), testTitle: `[paper-test] ${r.group} ${r.guid.slice(0, 8)}` }));
  if (!reels.length) throw new Error('no reels in the run');
  const ids = reels.map((r) => `'${r.reelId}'`).join(',');
  const ret = (table, cols) => jsonRows(`select ${cols.join(',')} from "${table}" where "reelId" in (${ids}) and "isActive" order by "reelId", ${table === 'ReelDocument' ? 'ordinal' : '"startTime", ordinal'}`);
  const documents = ret('ReelDocument', COMMON);
  const chunks = ret('ReelChunk', PIECE);
  const scenes = ret('ReelVisualScene', PIECE);
  const titleOf = new Map(reels.map((r) => [r.reelId, { from: r.testTitle, to: r.video.title }]));
  const retitle = (row) => {
    const t = titleOf.get(row.reelId);
    if (!t) return row;
    const fix = (s) => (typeof s === 'string' ? s.split(t.from).join(t.to) : s);
    return { ...row, title: fix(row.title), retrievalText: fix(row.retrievalText), description: fix(row.description), derivedSummary: fix(row.derivedSummary) };
  };
  const withText = (type) => (row) => ({ ...retitle(row), chunkText: row.evidenceText, evidenceType: type });
  const snapshot = {
    version: 'dataset-v2-snapshot-v3', createdAt: new Date().toISOString(), run: path.relative(process.cwd(), runDir),
    reels: reels.map((r) => ({ reelId: r.reelId, guid: r.guid, title: r.video.title, group: r.video.group, cell: r.video.cell, durationSeconds: r.video.durationSeconds })),
    documents: documents.map(retitle), chunks: chunks.map(withText('TRANSCRIPT')), scenes: scenes.map(withText('VISUAL')),
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(snapshot)}\n`);
  const per = new Map(reels.map((r) => [r.reelId, { chunks: 0, scenes: 0 }]));
  chunks.forEach((c) => { per.get(c.reelId).chunks += 1; });
  scenes.forEach((s) => { per.get(s.reelId).scenes += 1; });
  console.log(JSON.stringify({ reels: reels.length, documents: documents.length, chunks: chunks.length, scenes: scenes.length,
    reelsWithoutChunks: [...per.values()].filter((v) => !v.chunks).length, reelsWithoutScenes: [...per.values()].filter((v) => !v.scenes).length, out: path.relative(process.cwd(), out) }));
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
