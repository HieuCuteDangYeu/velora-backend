'use strict';
/**
 * Shared harness for paper experiments. Provider-free: it never calls a model;
 * the caller passes the function that does the work for one item.
 *
 * What it guarantees (the rules every paper run must meet):
 *   - Output goes to eval/results/<goal>/<timestamp>/ (or an existing run dir to resume).
 *   - manifest.json is written BEFORE the first item runs and finished after the
 *     last one: git commit (+dirty flag), config flags, model ids/versions,
 *     prompt versions (content hashes of the prompt files), dataset id + sha256,
 *     start/end time, and a status of complete | partial | failed.
 *   - Resumable: every finished item is one file under items/, keyed by a hash
 *     of its id. A rerun in the same directory skips finished items. Failures
 *     are recorded in errors.jsonl and are NOT cached, so a rerun retries them.
 *   - Held-out data is never selected by accident (see ./splits.cjs).
 *
 * Nothing here invents numbers: `summarize` only counts what is on disk.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RESULTS_ROOT = path.join(REPO_ROOT, 'eval', 'results');
const MANIFEST_VERSION = 1;

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const itemKey = (id) => sha256(String(id)).slice(0, 24);

function git(args, cwd = REPO_ROOT) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function gitState(cwd = REPO_ROOT) {
  const commit = git(['rev-parse', 'HEAD'], cwd);
  // Dirty = tracked files changed. Untracked files (such as eval/results/) do not count.
  const status = git(['status', '--porcelain', '--untracked-files=no'], cwd);
  return { commit, branch: git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd), dirty: status === null ? null : status.length > 0 };
}

/** Compact UTC timestamp usable as a directory name: 20261207T101530Z. */
function timestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** Content hashes of prompt files, so a prompt edit changes the recorded version. */
function hashFiles(files, root = REPO_ROOT) {
  const out = {};
  for (const f of files) {
    const abs = path.isAbsolute(f) ? f : path.join(root, f);
    out[path.relative(root, abs)] = fs.existsSync(abs) ? sha256(fs.readFileSync(abs)).slice(0, 16) : 'missing';
  }
  return out;
}

/** Identifies a dataset file by content, not by name. */
function describeDataset(file, { version, rows } = {}) {
  const buf = fs.readFileSync(file);
  const count = rows !== undefined ? rows : file.endsWith('.jsonl') ? buf.toString('utf8').split('\n').filter(Boolean).length : null;
  return { path: path.relative(REPO_ROOT, path.resolve(file)), sha256: sha256(buf), rows: count, version: version || null };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/**
 * Opens (or resumes) a run.
 *
 * @param {object} o
 * @param {string} o.goal       folder name under eval/results, e.g. "retrieval-ablation"
 * @param {string} [o.resumeDir] an existing run directory to continue
 * @param {string} [o.resultsRoot] override (tests)
 * @param {object} o.flags      every config flag/env the run depends on
 * @param {object} o.models     model ids + versions actually used
 * @param {object} [o.prompts]  { name: version-or-hash }; use hashFiles() for source files
 * @param {object} o.dataset    from describeDataset()
 * @param {object} [o.git]      { commit, branch, dirty } when there is no git checkout to read (a container)
 */
function openRun({ goal, resumeDir, resultsRoot = RESULTS_ROOT, flags = {}, models = {}, prompts = {}, dataset, cwd = REPO_ROOT, now = () => new Date(), git: gitOverride }) {
  if (!goal || !/^[a-z0-9][a-z0-9._-]*$/i.test(goal)) throw new Error(`goal must be a plain folder name, got ${JSON.stringify(goal)}`);
  if (!dataset || !dataset.sha256) throw new Error('dataset must come from describeDataset(): a result without a dataset version does not count');

  const dir = resumeDir ? path.resolve(resumeDir) : path.join(resultsRoot, goal, timestamp(now()));
  const manifestPath = path.join(dir, 'manifest.json');
  const resumed = fs.existsSync(manifestPath);
  fs.mkdirSync(path.join(dir, 'items'), { recursive: true });

  // `git` is for a run started where there is no checkout (a container): pass the commit the files came from.
  const git0 = gitOverride || gitState(cwd);
  let manifest;
  if (resumed) {
    manifest = readJson(manifestPath);
    // A resumed run must be the same experiment; mixing configs would make the numbers meaningless.
    const mismatches = [];
    if (manifest.goal !== goal) mismatches.push(`goal ${manifest.goal} != ${goal}`);
    if (manifest.dataset.sha256 !== dataset.sha256) mismatches.push('dataset sha256 differs');
    if (JSON.stringify(manifest.flags) !== JSON.stringify(flags)) mismatches.push('flags differ');
    if (JSON.stringify(manifest.models) !== JSON.stringify(models)) mismatches.push('models differ');
    if (JSON.stringify(manifest.prompts) !== JSON.stringify(prompts)) mismatches.push('prompts differ');
    if (mismatches.length) throw new Error(`cannot resume ${dir}: ${mismatches.join('; ')}`);
    manifest.segments.push({ startedAt: now().toISOString(), endedAt: null, commit: git0.commit, dirty: git0.dirty });
    manifest.status = 'running';
    manifest.endedAt = null;
  } else {
    manifest = {
      manifestVersion: MANIFEST_VERSION,
      goal,
      status: 'running',
      git: git0,
      flags,
      models,
      prompts,
      dataset,
      startedAt: now().toISOString(),
      endedAt: null,
      // One segment per process start; a resumed run has several, each with the commit it ran on.
      segments: [{ startedAt: now().toISOString(), endedAt: null, commit: git0.commit, dirty: git0.dirty }],
      counts: null,
    };
  }
  writeJsonAtomic(manifestPath, manifest);

  const itemFile = (id) => path.join(dir, 'items', `${itemKey(id)}.json`);
  const errorsFile = path.join(dir, 'errors.jsonl');

  const run = {
    dir,
    manifestPath,
    resumed,
    manifest,
    isDone: (id) => fs.existsSync(itemFile(id)),
    getItem: (id) => (fs.existsSync(itemFile(id)) ? readJson(itemFile(id)).result : undefined),
    saveItem(id, result) {
      writeJsonAtomic(itemFile(id), { id, result, savedAt: now().toISOString() });
    },
    recordError(id, error) {
      fs.appendFileSync(errorsFile, `${JSON.stringify({ id, error: String(error && error.message ? error.message : error), at: now().toISOString() })}\n`);
    },
    /** All finished items in input order is the caller's job; this returns [{id, result}] in file order. */
    readItems() {
      return fs
        .readdirSync(path.join(dir, 'items'))
        .filter((f) => f.endsWith('.json'))
        .map((f) => readJson(path.join(dir, 'items', f)));
    },
    /**
     * Runs `fn(item)` for every item not yet on disk. Sequential by default
     * (the local model serves one request at a time); `concurrency` is for
     * hosted APIs. A failing item is logged and skipped, never cached.
     */
    async runItems(items, fn, { idOf = (x) => x.id, concurrency = 1, onProgress } = {}) {
      const todo = items.filter((it) => !run.isDone(idOf(it)));
      let next = 0;
      let finished = 0;
      const worker = async () => {
        while (next < todo.length) {
          const it = todo[next++];
          const id = idOf(it);
          try {
            run.saveItem(id, await fn(it));
          } catch (e) {
            run.recordError(id, e);
          }
          finished += 1;
          if (onProgress) onProgress({ finished, todo: todo.length, skipped: items.length - todo.length, id });
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
      return { requested: items.length, skipped: items.length - todo.length, attempted: todo.length };
    },
    /**
     * Writes the end time and the true status. `expectedIds` is the full item
     * list: if any is missing on disk the run is `partial`, never `complete`.
     */
    finish(expectedIds, { failed = false } = {}) {
      const done = new Set(run.readItems().map((x) => String(x.id)));
      const missing = expectedIds.map(String).filter((id) => !done.has(id));
      const errors = fs.existsSync(errorsFile) ? fs.readFileSync(errorsFile, 'utf8').split('\n').filter(Boolean).length : 0;
      const m = readJson(manifestPath);
      const end = now().toISOString();
      m.endedAt = end;
      m.segments[m.segments.length - 1].endedAt = end;
      m.status = failed ? 'failed' : missing.length === 0 ? 'complete' : 'partial';
      m.counts = { expected: expectedIds.length, done: expectedIds.length - missing.length, missing: missing.length, errorLogLines: errors };
      writeJsonAtomic(manifestPath, m);
      run.manifest = m;
      return { status: m.status, ...m.counts, missingIds: missing };
    },
  };
  return run;
}

/** A run counts only if it has a finished manifest with the required fields. */
function validateManifest(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest missing'];
  if (!manifest.git || !manifest.git.commit) problems.push('git commit missing');
  for (const k of ['flags', 'models', 'prompts', 'dataset']) if (!manifest[k]) problems.push(`${k} missing`);
  if (!manifest.dataset || !manifest.dataset.sha256) problems.push('dataset sha256 missing');
  if (!manifest.startedAt) problems.push('startedAt missing');
  if (!manifest.endedAt) problems.push('endedAt missing (run unfinished)');
  if (manifest.status !== 'complete' && manifest.status !== 'partial' && manifest.status !== 'failed') problems.push(`status ${manifest.status}`);
  return problems;
}

module.exports = { REPO_ROOT, RESULTS_ROOT, openRun, validateManifest, hashFiles, describeDataset, gitState, timestamp, itemKey, sha256 };
