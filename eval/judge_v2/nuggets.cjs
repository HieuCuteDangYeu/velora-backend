#!/usr/bin/env node
'use strict';
/**
 * Nuggets, run once and then frozen.
 *   extract  one Haiku call per reference answer -> eval/nuggets/dev-100.json (status "draft") + dev-100.review.csv
 *   --set heldout-68 does the same for the 68 judged held-out cases (files git-ignored; see .gitignore)
 *   import   reads the CSV the owner edited back into the JSON (status "reviewed"); rows with action=delete are dropped
 *   freeze   marks the JSON "frozen" with a content hash; later runs refuse a file whose hash does not match
 * A run (noise.cjs) uses nuggets only when status is "frozen" unless --allow-draft is given, and says so in its manifest.
 */
const fs = require('node:fs');
const path = require('node:path');
const { sha256, REPO_ROOT } = require('../lib/run-harness.cjs');
const J = require('./judge.cjs');
const L = require('./lib/llm.cjs');
const D = require('./lib/data.cjs');

const DIR = path.join(REPO_ROOT, 'eval', 'nuggets');
// `heldout-68` holds held-out answers: its three files are git-ignored and are never committed (only their sha256 is).
const SETS = {
  'dev-100': { file: 'dev-100.json', csv: 'dev-100.review.csv' },
  'heldout-68': { file: 'heldout-68.json', csv: 'heldout-68.review.csv', references: 'heldout-68.references.json' },
  // Goal 13A: the content cases made for the new videos (eval/dataset-v2/answer_cases.cjs); same git-ignore rule as heldout-68
  'heldout-v3': { file: 'heldout-v3.json', csv: 'heldout-v3.review.csv', references: 'heldout-v3.references.json' },
};
const where = (set = 'dev-100') => {
  if (!SETS[set]) throw new Error(`unknown nugget set "${set}" (${Object.keys(SETS).join(', ')})`);
  const o = SETS[set];
  return { set, file: path.join(DIR, o.file), csv: path.join(DIR, o.csv), references: o.references ? path.join(DIR, o.references) : null };
};
const FILE = where().file;
const CSV = where().csv;
const HEADER = ['case_id', 'answer_type', 'question', 'nugget_id', 'importance', 'nugget', 'action', 'comment'];

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i += 1; row.push(cell); cell = ''; if (row.some((c) => c !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const contentHash = (cases) => sha256(JSON.stringify(cases)).slice(0, 32);

function writeCsv(doc, csv = CSV) {
  const lines = [HEADER.join(',')];
  for (const [id, c] of Object.entries(doc.cases)) {
    for (const n of c.nuggets) lines.push([id, c.answerType, c.question, n.id, n.importance, n.text, 'keep', ''].map(csvCell).join(','));
  }
  fs.writeFileSync(csv, `${lines.join('\n')}\n`);
}

/** The held-out content cases that have a reference answer (the cases the generation ablation judges). */
function heldOutCases() {
  const G = require('../gen_ablation/lib.cjs');
  const { JUDGED_TYPES } = require('../gen_ablation/score.cjs');
  return G.loadHeldOut().filter((c) => JUDGED_TYPES.includes(c.answerType) && c.referenceAnswer && c.fixture);
}

/** The content cases of the Goal 13A answer set (git-ignored, in .benchmarks/dataset-v2/answer-v3). */
function heldOutCasesV3() {
  const { JUDGED_TYPES } = require('../gen_ablation/score.cjs');
  const dir = path.join(REPO_ROOT, '.benchmarks/dataset-v2/answer-v3');
  const rows = JSON.parse(fs.readFileSync(path.join(dir, 'held_out.json'), 'utf8'));
  const fixtures = JSON.parse(fs.readFileSync(path.join(dir, 'held_out-fixtures.json'), 'utf8'));
  return rows.map((r) => ({ id: r.id, row: r, fixture: fixtures[r.id], bucket: r.metadata.bucket, answerType: r.metadata.answerType, question: r.input.question,
    referenceAnswer: r.expectedOutput.referenceAnswer ?? null, relevantEvidenceIds: r.expectedOutput.relevantEvidenceIds ?? [] }))
    .filter((c) => JUDGED_TYPES.includes(c.answerType) && c.referenceAnswer && c.fixture).sort((a, b) => a.id.localeCompare(b.id));
}

async function extract({ concurrency = 6, count = 100, model = J.SETTINGS.judge.model, set = 'dev-100' } = {}) {
  const { file: FILE, csv: CSV, references } = where(set);
  if (fs.existsSync(FILE) && JSON.parse(fs.readFileSync(FILE, 'utf8')).status !== 'draft') throw new Error('nuggets are already reviewed or frozen; refusing to overwrite');
  const judge = L.makeClaudeJudge({ model });
  const heldOut = set.startsWith('heldout-');
  const selected = set === 'heldout-v3' ? heldOutCasesV3() : heldOut ? heldOutCases() : D.selectCases(D.loadDevCases(), { count }).selected;
  const prior = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')).cases : {};
  const cases = { ...prior };
  let failed = 0;
  await L.mapLimit(selected, concurrency, async (c) => {
    if (cases[c.id]) return;
    try {
      const nuggets = await J.extractNuggets(judge, { question: c.question, reference: c.referenceAnswer });
      cases[c.id] = { answerType: c.answerType, question: c.question, referenceWords: c.referenceAnswer.split(/\s+/).length, nuggets };
    } catch (e) { failed += 1; console.error(`${c.id}: ${e.message}`); }
    process.stderr.write(`\r${Object.keys(cases).length}/${selected.length}`);
  });
  process.stderr.write('\n');
  const ordered = Object.fromEntries(Object.entries(cases).sort(([a], [b]) => a.localeCompare(b)));
  const dataset = heldOut ? { heldOut: sha256(JSON.stringify(selected.map((c) => [c.id, c.question, c.referenceAnswer]))) } : D.datasetFingerprint();
  const doc = { status: 'draft', set, model, prompt: J.promptHashes()[J.SETTINGS.prompts.nuggetsExtract], dataset, createdAt: new Date().toISOString(), cases: ordered };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, `${JSON.stringify(doc, null, 2)}\n`);
  writeCsv(doc, CSV);
  // what the review page shows next to the nuggets: the reference answer and the source text it was written from
  if (references) fs.writeFileSync(references, `${JSON.stringify(selected.map((c) => ({ id: c.id, expectedOutput: { referenceAnswer: c.referenceAnswer }, goldText: D.goldWindow(c.fixture, c.relevantEvidenceIds) })), null, 2)}\n`);
  return { cases: Object.keys(ordered).length, failed, nuggets: Object.values(ordered).reduce((s, c) => s + c.nuggets.length, 0), file: FILE, csv: CSV };
}

function importCsv(csvFile, set = 'dev-100') {
  const { file: FILE, csv } = where(set);
  csvFile ??= csv;
  const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (doc.status === 'frozen') throw new Error('nuggets are frozen; refusing to import');
  const rows = parseCsv(fs.readFileSync(csvFile, 'utf8'));
  const head = rows.shift();
  if (head.join(',') !== HEADER.join(',')) throw new Error('unexpected CSV header');
  const idx = Object.fromEntries(HEADER.map((h, i) => [h, i]));
  const next = {};
  for (const r of rows) {
    const id = r[idx.case_id];
    if (!doc.cases[id]) throw new Error(`unknown case ${id}`);
    const action = (r[idx.action] || 'keep').trim().toLowerCase();
    if (!['keep', 'delete'].includes(action)) throw new Error(`bad action "${action}" for ${id}`);
    if (action === 'delete') continue;
    const importance = r[idx.importance].trim().toLowerCase();
    if (!['vital', 'okay'].includes(importance)) throw new Error(`bad importance "${importance}" for ${id}`);
    const text = r[idx.nugget].trim();
    if (!text) throw new Error(`empty nugget for ${id}`);
    (next[id] ??= []).push({ id: r[idx.nugget_id].trim() || `n${(next[id]?.length ?? 0) + 1}`, text, importance });
  }
  for (const id of Object.keys(doc.cases)) {
    if (!next[id]?.length) throw new Error(`case ${id} has no nuggets left; a case needs at least one`);
    doc.cases[id].nuggets = next[id];
  }
  doc.status = 'reviewed';
  doc.reviewedAt = new Date().toISOString();
  fs.writeFileSync(FILE, `${JSON.stringify(doc, null, 2)}\n`);
  return { cases: Object.keys(doc.cases).length, nuggets: Object.values(doc.cases).reduce((s, c) => s + c.nuggets.length, 0) };
}

function freeze(set = 'dev-100') {
  const { file: FILE } = where(set);
  const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (doc.status !== 'reviewed') throw new Error('freeze needs status "reviewed" (run import after the CSV review)');
  doc.status = 'frozen';
  doc.frozenAt = new Date().toISOString();
  doc.contentHash = contentHash(doc.cases);
  fs.writeFileSync(FILE, `${JSON.stringify(doc, null, 2)}\n`);
  return { contentHash: doc.contentHash };
}

/** Loads nuggets for a run. Frozen files are hash-checked; a draft needs allowDraft and is reported as such. */
function loadNuggets({ allowDraft = false, set = 'dev-100' } = {}) {
  const doc = JSON.parse(fs.readFileSync(where(set).file, 'utf8'));
  if (doc.status === 'frozen' && contentHash(doc.cases) !== doc.contentHash) throw new Error('frozen nuggets were edited after the freeze');
  if (doc.status !== 'frozen' && !allowDraft) throw new Error(`nuggets are ${doc.status}, not frozen; review them or pass --allow-draft`);
  return doc;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--set');
  const set = at >= 0 ? argv.splice(at, 2)[1] : 'dev-100';
  const cmd = argv[0];
  const run = { extract: () => extract({ set }), import: () => importCsv(argv[1], set), freeze: async () => freeze(set) }[cmd];
  if (!run) { console.error('usage: nuggets.cjs [--set dev-100|heldout-68|heldout-v3] extract|import [csv]|freeze'); process.exit(2); }
  Promise.resolve(run()).then((r) => console.log(JSON.stringify(r, null, 2))).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { extract, importCsv, freeze, loadNuggets, parseCsv, where, heldOutCases, heldOutCasesV3, FILE, CSV, HEADER };
