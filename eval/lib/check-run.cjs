#!/usr/bin/env node
'use strict';
/**
 * Prints whether a run directory counts as a result (rule 4) and what is in it.
 *   node eval/lib/check-run.cjs eval/results/<goal>/<timestamp>
 * Exit code 1 when the manifest is missing or incomplete.
 */
const fs = require('node:fs');
const path = require('node:path');
const { validateManifest } = require('./run-harness.cjs');

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node eval/lib/check-run.cjs <run-dir>');
  process.exit(2);
}
const manifestPath = path.join(dir, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`NO MANIFEST: ${dir} does not count as a result`);
  process.exit(1);
}
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const problems = validateManifest(m);
const items = fs.existsSync(path.join(dir, 'items')) ? fs.readdirSync(path.join(dir, 'items')).filter((f) => f.endsWith('.json')).length : 0;
console.log(JSON.stringify({ dir, goal: m.goal, status: m.status, commit: m.git && m.git.commit, dirty: m.git && m.git.dirty, dataset: m.dataset && m.dataset.sha256, startedAt: m.startedAt, endedAt: m.endedAt, itemsOnDisk: items, counts: m.counts, problems }, null, 2));
if (m.git && m.git.dirty) console.error('WARNING: run started with uncommitted tracked changes; the commit hash alone does not reproduce it');
if (m.status === 'partial') console.error('WARNING: partial run; report it as partial');
process.exit(problems.length ? 1 : 0);
