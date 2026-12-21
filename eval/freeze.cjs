#!/usr/bin/env node
'use strict';
/**
 * Freeze the experiment configuration before the final runs.
 *
 *   node eval/freeze.cjs --dry-run            print what would be written; change nothing
 *   node eval/freeze.cjs                      tag HEAD paper-freeze-<YYYYMMDD> and write eval/FROZEN.md
 *   node eval/freeze.cjs --check              exit 1 if any prompt file, judge id or dataset differs from FROZEN.md
 *
 * Options: --date YYYYMMDD (default: today, UTC)  --allow-dirty  --out <path>
 *          --config <path> (default eval/freeze.config.json)  --tag-prefix <text> (default paper-freeze-)
 * A later freeze of new datasets (Goal 13A) uses its own config and file, and leaves the first one valid:
 *   node eval/freeze.cjs --config eval/freeze.v3.config.json --out eval/FROZEN-v3.md --tag-prefix paper-freeze-v3- --date 20261218
 * A config may `extends` another (its prompt files and judge entries are reused) and a dataset entry may `exclude` names that belong to a later freeze.
 * `--check` without --out verifies eval/FROZEN.md and, when it exists, eval/FROZEN-v3.md.
 * A dataset file under .benchmarks/ (private held-out data) that is absent from the checkout is reported as not verified, not as drift; if present it must match.
 *
 * It refuses to freeze with uncommitted changes to tracked files (the tag would not describe what ran),
 * and refuses to re-use an existing tag. Commit FROZEN.md after freezing. What is recorded:
 * git commit, the sha256 of every prompt-bearing source file, the judge model id and evaluator version
 * (read from the files that define them), and the sha256 of every dataset file. After the freeze,
 * prompts are not edited; `--check` is how a later run proves it.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const h = require('./lib/run-harness.cjs');

const ROOT = h.REPO_ROOT;
const DEFAULT_CONFIG = 'eval/freeze.config.json';
const LATER = [{ config: 'eval/freeze.v3.config.json', out: 'eval/FROZEN-v3.md' }, { config: 'eval/freeze.v3-nuggets.config.json', out: 'eval/FROZEN-v3-nuggets.md' }];
const BEGIN = '<!-- freeze-data:begin -->';
const END = '<!-- freeze-data:end -->';

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  return a;
}
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const hashFile = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? h.sha256(fs.readFileSync(path.join(ROOT, rel))) : 'MISSING');

/** Everything that is frozen, as plain data. */
function loadConfig(rel) {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  if (!c.extends) return c;
  const base = loadConfig(c.extends);
  return { ...base, ...c, promptFiles: c.promptFiles || base.promptFiles, judge: c.judge || base.judge };
}

function collect(config) {
  const prompts = Object.fromEntries(config.promptFiles.map((f) => [f, hashFile(f)]));
  const judge = {};
  for (const j of config.judge) {
    const file = path.join(ROOT, j.file);
    const m = fs.existsSync(file) ? new RegExp(j.pattern).exec(fs.readFileSync(file, 'utf8')) : null;
    judge[j.name] = m ? { value: m[1], source: j.file } : { value: 'NOT FOUND', source: j.file };
  }
  const datasets = {};
  for (const d of config.datasets) {
    const dir = path.join(ROOT, d.dir);
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isFile() && (!d.only || d.only.includes(n)) && !(d.exclude || []).includes(n)).sort() : [];
    if (!names.length) datasets[`${d.dir}/ (${d.name})`] = 'MISSING';
    for (const n of names) datasets[path.posix.join(d.dir, n)] = hashFile(path.posix.join(d.dir, n));
  }
  return { prompts, judge, datasets };
}

function render({ tag, date, commit, branch, data }) {
  const table = (rows, head) => [`| ${head[0]} | ${head[1]} |`, '|---|---|', ...rows.map(([k, v]) => `| \`${k}\` | \`${v}\` |`)].join('\n');
  const body = { tag, date, commit, ...data };
  return `# Frozen experiment configuration

Written by \`node eval/freeze.cjs\`. After this freeze, prompts are not edited. Verify with \`node eval/freeze.cjs --check\`.

- Git tag: \`${tag}\`
- Commit: \`${commit}\` (branch \`${branch}\`)
- Date (UTC): ${date}

## Judge
${table(Object.entries(data.judge).map(([k, v]) => [k, `${v.value}  (${v.source})`]), ['Item', 'Value'])}

## Prompt files (sha256)
${table(Object.entries(data.prompts), ['File', 'sha256'])}

## Datasets (sha256)
${table(Object.entries(data.datasets), ['File', 'sha256'])}

${BEGIN}
\`\`\`json
${JSON.stringify(body, null, 2)}
\`\`\`
${END}
`;
}

function readFrozen(file) {
  const text = fs.readFileSync(file, 'utf8');
  const a = text.indexOf(BEGIN), b = text.indexOf(END);
  if (a < 0 || b < 0) throw new Error(`${file} has no freeze-data block`);
  return JSON.parse(text.slice(a + BEGIN.length, b).replace(/^\s*```json\s*/, '').replace(/\s*```\s*$/, ''));
}

function diff(frozen, now) {
  const problems = [];
  for (const section of ['prompts', 'datasets']) {
    for (const k of new Set([...Object.keys(frozen[section]), ...Object.keys(now[section])])) {
      if (frozen[section][k] !== now[section][k]) problems.push(`${section}: ${k} ${frozen[section][k] ? (now[section][k] ? 'CHANGED' : 'REMOVED') : 'ADDED'}`);
    }
  }
  for (const k of Object.keys(frozen.judge)) if ((now.judge[k] || {}).value !== frozen.judge[k].value) problems.push(`judge: ${k} ${frozen.judge[k].value} -> ${(now.judge[k] || {}).value}`);
  return problems;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig(args.config || DEFAULT_CONFIG);
  const out = path.resolve(ROOT, args.out || 'eval/FROZEN.md');
  const data = collect(config);

  if (args.check) {
    const targets = [{ out, data }];
    if (!args.out && !args.config) for (const l of LATER) if (fs.existsSync(path.join(ROOT, l.out))) targets.push({ out: path.join(ROOT, l.out), data: collect(loadConfig(l.config)) });
    let bad = false;
    for (const t of targets) {
      // Held-out data lives in the git-ignored .benchmarks/. A checkout without that folder cannot verify it: say so, never call it verified.
      // With the folder present, every file must match.
      const noPrivate = !fs.existsSync(path.join(ROOT, '.benchmarks'));
      const isPrivate = (p) => /^datasets: (\.benchmarks\/|eval\/nuggets\/heldout-v3\.json |eval\/nuggets\/ \(Goal 13A frozen nuggets)/.test(p); // the nugget file is git-ignored too
      const all = diff(readFrozen(t.out), t.data);
      const problems = noPrivate ? all.filter((p) => !isPrivate(p)) : all;
      if (noPrivate && all.length !== problems.length) console.log(`NOTE: ${path.relative(ROOT, t.out)} has private held-out files (.benchmarks/) that are not in this checkout; ${all.length - problems.length} entries not verified`);
      if (problems.length) { bad = true; console.error(`DRIFT since the freeze (${path.relative(ROOT, t.out)}):\n  ${problems.join('\n  ')}`); continue; }
      console.log(`OK: ${Object.keys(t.data.prompts).length} prompt files, ${Object.keys(t.data.datasets).length} dataset files, judge ids match ${path.relative(ROOT, t.out)}`);
    }
    if (bad) process.exit(1);
    return;
  }

  const date = args.date || new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (!/^\d{8}$/.test(date)) throw new Error('--date must be YYYYMMDD');
  const tag = `${args['tag-prefix'] || 'paper-freeze-'}${date}`;
  const missing = [...Object.entries(data.prompts).filter(([, v]) => v === 'MISSING').map(([k]) => k), ...Object.entries(data.judge).filter(([, v]) => v.value === 'NOT FOUND').map(([k]) => k)];
  if (missing.length) throw new Error(`cannot freeze, missing: ${missing.join(', ')}`);

  const dirty = git(['status', '--porcelain', '--untracked-files=no']);
  const commit = git(['rev-parse', 'HEAD']);
  const text = render({ tag, date, commit, branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), data });
  if (args['dry-run']) {
    console.log(text);
    console.error(`(dry run: no tag, no file${dirty ? '; WARNING: tracked files are modified, a real freeze would refuse' : ''})`);
    return;
  }
  // The tag check comes first: re-running a freeze rewrites its file, which makes the tree dirty, and "already exists" is the useful answer then.
  if (git(['tag', '--list', tag])) throw new Error(`tag ${tag} already exists; a freeze is never overwritten`);
  if (dirty && !args['allow-dirty']) throw new Error('tracked files have uncommitted changes; commit them first (or --allow-dirty, which makes the tag misleading)');
  git(['tag', '-a', tag, '-m', `Paper freeze ${date}: prompts, judge and datasets frozen (see ${path.relative(ROOT, out)})`]);
  fs.writeFileSync(out, text);
  console.log(`tagged ${tag} at ${commit.slice(0, 8)}; wrote ${path.relative(ROOT, out)}. Commit it, then run --check before each final run.`);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { collect, diff, render, readFrozen };
