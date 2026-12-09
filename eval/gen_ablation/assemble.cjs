#!/usr/bin/env node
'use strict';
/**
 * Goal 4b: one results folder for the paper tables. The saved generations are reused; only naive_rag was regenerated (its route
 * demanded transcript AND visual evidence of every answer, fixed in cab27831).
 *   node eval/gen_ablation/assemble.cjs assemble --base <goal 4 run> --naive <regenerated naive_rag run>
 *       items of every config except naive_rag come from --base, naive_rag's from --naive; the old naive_rag items are kept under
 *       superseded/ (they are in the per-item archive, never in git).
 *   node eval/gen_ablation/assemble.cjs finalize --dir <assembled run> --score <score run> --archive <tar.gz> [--nuggets heldout-68]
 *       records the judge run, the held-out nugget hashes (hashes only) and the per-item archive path and sha256 in manifest.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { REPO_ROOT } = require('../lib/run-harness.cjs');

const parse = (argv) => { const a = { _: [] }; for (let i = 0; i < argv.length; i += 1) { if (!argv[i].startsWith('--')) a._.push(argv[i]); else { const n = argv[i + 1]; if (n && !n.startsWith('--')) { a[argv[i].slice(2)] = n; i += 1; } else a[argv[i].slice(2)] = true; } } return a; };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const itemsOf = (dir) => fs.readdirSync(path.join(dir, 'items')).map((f) => ({ file: f, doc: readJson(path.join(dir, 'items', f)) }));

function assemble(args) {
  const base = path.resolve(args.base); const naive = path.resolve(args.naive);
  const bm = readJson(path.join(base, 'manifest.json')); const nm = readJson(path.join(naive, 'manifest.json'));
  if (bm.dataset.sha256 !== nm.dataset.sha256) throw new Error('the two runs were made on different datasets');
  if (JSON.stringify(bm.flags.defaults) !== JSON.stringify(nm.flags.defaults)) throw new Error('the two runs have different default flags');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const out = path.join(REPO_ROOT, 'eval', 'results', 'gen_ablation', stamp);
  fs.mkdirSync(path.join(out, 'items'), { recursive: true });
  fs.mkdirSync(path.join(out, 'superseded', 'naive_rag_v1'), { recursive: true });
  const kept = { fromBase: 0, fromNaive: 0, superseded: 0 };
  for (const { file, doc } of itemsOf(base)) {
    if (doc.result.config === 'naive_rag') { fs.copyFileSync(path.join(base, 'items', file), path.join(out, 'superseded', 'naive_rag_v1', file)); kept.superseded += 1; } else { fs.copyFileSync(path.join(base, 'items', file), path.join(out, 'items', file)); kept.fromBase += 1; }
  }
  for (const { file, doc } of itemsOf(naive)) {
    if (doc.result.config !== 'naive_rag') continue;
    fs.copyFileSync(path.join(naive, 'items', file), path.join(out, 'items', `naive-${file}`)); kept.fromNaive += 1;
  }
  const configs = Object.keys(bm.flags.configs);
  const generationRuns = Object.fromEntries(configs.map((c) => [c, c === 'naive_rag' ? { run: path.basename(naive), commit: nm.git.commit } : { run: path.basename(base), commit: bm.git.commit }]));
  const manifest = { ...bm, manifestVersion: bm.manifestVersion, goal: 'gen_ablation (goal 4b: paper-ready results)', generationRuns,
    git: { ...bm.git, note: 'commit of the base generation run; see generationRuns for each configuration', commit: bm.git.commit },
    changes: { naive_rag: { regenerated: true, commit: nm.git.commit, why: 'NAIVE_RAG route demanded transcript and visual evidence of every answer (router-derived contract); 136 of 160 first-run turns ended in the no-context fallback',
      supersededRun: path.basename(base) } }, assembledAt: new Date().toISOString(), counts: kept };
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of ['production-settings.json']) if (fs.existsSync(path.join(base, f))) fs.copyFileSync(path.join(base, f), path.join(out, f));
  console.log(JSON.stringify({ dir: path.relative(REPO_ROOT, out), ...kept }, null, 2));
}

function finalize(args) {
  const dir = path.resolve(args.dir); const manifestFile = path.join(dir, 'manifest.json');
  const m = readJson(manifestFile);
  const score = path.resolve(args.score);
  m.judge = { version: readJson(path.join(score, 'manifest.json')).flags.judgeVersion, scoreRun: path.basename(score), juror: 'claude-haiku-4-5-20251001, temperature 0 (Codex juror not used)' };
  if (args.nuggets) {
    const D = path.join(REPO_ROOT, 'eval', 'nuggets');
    const files = ['json', 'review.csv', 'references.json'].map((x) => `${args.nuggets}.${x}`);
    const doc = readJson(path.join(D, files[0]));
    if (doc.status !== 'frozen') throw new Error('the held-out nuggets are not frozen');
    m.heldOutNuggets = { set: args.nuggets, status: doc.status, contentHash: doc.contentHash, frozenAt: doc.frozenAt, files: Object.fromEntries(files.map((f) => [f, sha256(fs.readFileSync(path.join(D, f)))])), note: 'hashes only; the files hold held-out answers and are git-ignored' };
  }
  if (args.archive) m.archive = { path: path.resolve(args.archive), sha256: sha256(fs.readFileSync(path.resolve(args.archive))), note: 'Held-out data (answers, judge items, traces). Kept outside the repo (public); not committed.' };
  fs.writeFileSync(manifestFile, `${JSON.stringify(m, null, 2)}\n`);
  console.log(JSON.stringify({ judge: m.judge, heldOutNuggets: m.heldOutNuggets?.contentHash, archive: m.archive?.sha256 }, null, 2));
}

const [cmd, ...rest] = process.argv.slice(2);
const args = parse(rest);
if (require.main === module) { try { ({ assemble, finalize }[cmd] ?? (() => { throw new Error('usage: assemble.cjs assemble|finalize ...'); }))(args); } catch (e) { console.error(e.message); process.exit(1); } }
module.exports = { assemble, finalize };
