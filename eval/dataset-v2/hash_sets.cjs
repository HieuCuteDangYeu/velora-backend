#!/usr/bin/env node
'use strict';
/**
 * Writes eval/nuggets/heldout-v3.sha256.json: sha256 of the git-ignored held-out files of Goal 13A (answer cases, nuggets, retrieval rows,
 * the reel map) plus counts, never any text. Same shape as heldout-68.sha256.json. Nugget status is copied from the nugget file: "draft" until
 * the owner has reviewed it.
 *   node eval/dataset-v2/hash_sets.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const ROOT = path.resolve(__dirname, '../..');
const files = {
  'eval/nuggets/heldout-v3.json': path.join(ROOT, 'eval/nuggets/heldout-v3.json'),
  'eval/nuggets/heldout-v3.review.csv': path.join(ROOT, 'eval/nuggets/heldout-v3.review.csv'),
  'eval/nuggets/heldout-v3.references.json': path.join(ROOT, 'eval/nuggets/heldout-v3.references.json'),
  '.benchmarks/dataset-v2/answer-v3/held_out.json': path.join(ROOT, '.benchmarks/dataset-v2/answer-v3/held_out.json'),
  '.benchmarks/dataset-v2/answer-v3/held_out-fixtures.json': path.join(ROOT, '.benchmarks/dataset-v2/answer-v3/held_out-fixtures.json'),
  '.benchmarks/dataset-v2/rag-diverse-v3.jsonl': path.join(ROOT, '.benchmarks/dataset-v2/rag-diverse-v3.jsonl'),
  '.benchmarks/dataset-v2/reel-map-v3.json': path.join(ROOT, '.benchmarks/dataset-v2/reel-map-v3.json'),
};
const T3 = path.join(ROOT, '.benchmarks/dataset-v2/t3-sets.json'); // the T3 case sets (owner-confirmed 2026-12-21), written by hand once
if (fs.existsSync(T3)) files['.benchmarks/dataset-v2/t3-sets.json'] = T3;
for (const [k, f] of Object.entries(files)) if (!fs.existsSync(f)) throw new Error(`missing ${k}`);
const nug = JSON.parse(fs.readFileSync(files['eval/nuggets/heldout-v3.json'], 'utf8'));
const rows = JSON.parse(fs.readFileSync(files['.benchmarks/dataset-v2/answer-v3/held_out.json'], 'utf8'));
const ret = fs.readFileSync(files['.benchmarks/dataset-v2/rag-diverse-v3.jsonl'], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const count = (xs, f) => xs.reduce((a, x) => { const k = f(x); a[k] = (a[k] || 0) + 1; return a; }, {});
const out = {
  note: 'sha256 of the git-ignored held-out files of Goal 13A (new videos). The files themselves are never committed.',
  status: nug.status === 'frozen' ? 'frozen' : nug.status === 'reviewed' ? `nuggets are reviewed by the owner (imported ${nug.reviewedAt}), not frozen` : `nuggets are ${nug.status}: generated with the frozen nugget prompt, not yet reviewed by the owner`,
  createdAt: new Date().toISOString(),
  contentHash: nug.contentHash ?? null,
  nuggetPromptSha256: nug.prompt ?? null,
  counts: {
    answerCases: rows.length,
    contentCases: rows.filter((r) => r.metadata.bucket !== 'ABSTENTION').length,
    unanswerableCases: rows.filter((r) => r.metadata.bucket === 'ABSTENTION').length,
    answerTypes: count(rows, (r) => r.metadata.answerType),
    videosWithContentCases: new Set(rows.filter((r) => r.metadata.bucket !== 'ABSTENTION').map((r) => r.metadata.youtubeId)).size,
    nuggetCases: Object.keys(nug.cases).length,
    nuggets: Object.values(nug.cases).reduce((s, c) => s + c.nuggets.length, 0),
    retrievalRows: ret.length,
    retrievalStatus: count(ret, (r) => r.status),
    retrievalTypes: count(ret, (r) => r.type),
    retrievalTiers: count(ret, (r) => r.referenceTier),
    retrievalVideos: new Set(ret.map((r) => r.fixtureId)).size,
  },
  files: Object.fromEntries(Object.entries(files).map(([k, f]) => [k, sha(f)])),
};
if (fs.existsSync(T3)) { // counts and hashes of the id lists only
  const t3 = JSON.parse(fs.readFileSync(T3, 'utf8'));
  out.t3Sets = Object.fromEntries(Object.entries(t3.sets).map(([k, ids]) => [k, { cases: ids.length, idListSha256: crypto.createHash('sha256').update(ids.join('\n')).digest('hex') }]));
}
if (arg('edited-csv')) { // the owner's finished review (kept outside the repo): its hash and what it changed, counts only
  const edited = arg('edited-csv'); const rowsCsv = fs.readFileSync(edited, 'utf8').split('\n');
  out.reviewExport = { file: path.basename(edited), sha256: sha(edited), where: 'outside git (~/Documents/velora-eval-archives/goal13a-nuggets)',
    flaggedCases: rowsCsv.filter((l) => /^"[^"]+","[^"]+","(?:[^"]|"")*","[^"]*","[^"]*","(?:[^"]|"")*","(keep|delete)","FLAG/.test(l)).length };
}
fs.writeFileSync(path.join(ROOT, arg('out', 'eval/nuggets/heldout-v3.sha256.json')), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({ status: out.status, counts: out.counts }));
