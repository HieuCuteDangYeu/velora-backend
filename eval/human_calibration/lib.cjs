'use strict';
/** Paths, archive check and loaders for the human-calibration study (Goal 6). Nothing here is written to git except through
 *  eval/results/human-calibration; everything with held-out text lives in PRIVATE_DIR. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const GOAL_4B = path.join(REPO_ROOT, 'eval/results/gen_ablation/20261209T163918Z');
const PRIVATE_DIR = process.env.HC_PRIVATE_DIR || path.join(os.homedir(), 'Documents/velora-eval-archives/human-calibration');
const SEED = 20261214;
const CONFIGS = ['full', 'naive_rag', 'no_verifier', 'no_sufficiency_check', 'transcript_only'];
const SAMPLE_CASES = 20;
const SCENE_CASES = 5; // question category SCENE_DESCRIPTION is the visual one

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };
const privatePath = (...parts) => path.join(PRIVATE_DIR, ...parts);

function goal4bManifest() { return readJson(path.join(GOAL_4B, 'manifest.json')); }

/** Checks the Goal 4b archive against the manifest hash and extracts it once into PRIVATE_DIR/work. Returns the work dir. */
function ensureArchive() {
  const manifest = goal4bManifest();
  const archive = manifest.archive.path;
  const actual = sha256(fs.readFileSync(archive));
  if (actual !== manifest.archive.sha256) throw new Error(`archive hash mismatch: ${actual} != ${manifest.archive.sha256}`);
  const work = privatePath('work');
  const stamp = path.join(work, '.archive-sha256');
  if (!(fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === actual)) {
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true, mode: 0o700 });
    cp.execFileSync('tar', ['xzf', archive, '-C', work]);
    fs.writeFileSync(stamp, actual);
  }
  return { work, archiveSha256: actual, scoreRun: manifest.judge.scoreRun, generationRun: path.basename(GOAL_4B) };
}

/** Every saved answer of the generation ablation, by `config|caseId`. */
function loadAnswers(work, generationRun) {
  const dir = path.join(work, 'eval/results/gen_ablation', generationRun, 'items');
  const out = new Map();
  for (const f of fs.readdirSync(dir)) { const x = readJson(path.join(dir, f)); out.set(x.id, x.result); }
  return out;
}

/** The Judge v2.4 score records of the Goal 4b run, by `config|caseId` (scores and counts only). */
function loadJudgeRecords(work, scoreRun) {
  const dir = path.join(work, 'eval/results/gen_ablation_judge', scoreRun, 'items');
  const out = new Map();
  for (const f of fs.readdirSync(dir)) { const x = readJson(path.join(dir, f)); out.set(x.id, x.result); }
  return out;
}

/** Largest-remainder split of `total` seats over the categories in proportion to their size, with some categories pinned. */
function allocate(sizes, total, pinned = {}) {
  const seats = { ...pinned };
  let left = total - Object.values(pinned).reduce((a, b) => a + b, 0);
  const free = Object.keys(sizes).filter((k) => !(k in pinned));
  const mass = free.reduce((a, k) => a + sizes[k], 0);
  const exact = Object.fromEntries(free.map((k) => [k, (left * sizes[k]) / mass]));
  for (const k of free) seats[k] = Math.floor(exact[k]);
  left -= free.reduce((a, k) => a + seats[k], 0);
  for (const k of [...free].sort((a, b) => (exact[b] - Math.floor(exact[b])) - (exact[a] - Math.floor(exact[a])) || a.localeCompare(b)).slice(0, left)) seats[k] += 1;
  return seats;
}

/** Deterministic order by a seeded hash (same idea as eval/judge_v2/lib/data.cjs selectCases). */
const seededOrder = (ids, seed, label = '') => [...ids].sort((a, b) => sha256(`${seed}:${label}${a}`).localeCompare(sha256(`${seed}:${label}${b}`)));

module.exports = { REPO_ROOT, GOAL_4B, PRIVATE_DIR, SEED, CONFIGS, SAMPLE_CASES, SCENE_CASES, sha256, readJson, writeJson, privatePath, goal4bManifest, ensureArchive,
  loadAnswers, loadJudgeRecords, allocate, seededOrder };
