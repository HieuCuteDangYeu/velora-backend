'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./run-harness.cjs');
const splits = require('./splits.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'harness-'));
const dataset = { path: 'x.jsonl', sha256: 'abc', rows: 3, version: 'v1' };
const base = (resultsRoot, extra = {}) => ({ goal: 'demo', resultsRoot, flags: { a: 1 }, models: { m: 'x@1' }, prompts: { p: 'h1' }, dataset, ...extra });
const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

test('manifest is written before any item runs, with git, flags, models, prompts, dataset', async () => {
  const root = tmp();
  const run = h.openRun(base(root));
  const m = JSON.parse(fs.readFileSync(run.manifestPath, 'utf8'));
  assert.equal(m.status, 'running');
  assert.ok(m.git.commit && /^[0-9a-f]{40}$/.test(m.git.commit));
  assert.deepEqual([m.flags, m.models, m.prompts, m.dataset.sha256], [{ a: 1 }, { m: 'x@1' }, { p: 'h1' }, 'abc']);
  assert.ok(m.startedAt && m.endedAt === null);
  assert.match(path.relative(root, run.dir), /^demo[\\/]\d{8}T\d{6}Z$/);
});

test('a run without a checkout takes the git state it is given', () => {
  const run = h.openRun(base(tmp(), { cwd: tmp(), git: { commit: 'a'.repeat(40), branch: 'x', dirty: false } }));
  assert.equal(run.manifest.git.commit, 'a'.repeat(40));
  assert.deepEqual(h.validateManifest({ ...run.manifest, endedAt: 'x', status: 'complete' }), []);
});

test('finish marks complete only when every expected item is on disk', async () => {
  const run = h.openRun(base(tmp()));
  await run.runItems(items, async (it) => ({ v: it.id }));
  const r = run.finish(items.map((i) => i.id));
  assert.equal(r.status, 'complete');
  assert.deepEqual(h.validateManifest(run.manifest), []);
});

test('a failing item is logged, not cached, and makes the run partial', async () => {
  const run = h.openRun(base(tmp()));
  await run.runItems(items, async (it) => {
    if (it.id === 'b') throw new Error('model timeout');
    return { ok: true };
  });
  const r = run.finish(items.map((i) => i.id));
  assert.equal(r.status, 'partial');
  assert.deepEqual(r.missingIds, ['b']);
  assert.equal(r.errorLogLines, 1);
  assert.equal(run.isDone('b'), false);
});

test('resume skips finished items, retries failed ones, and records a second segment', async () => {
  const root = tmp();
  const first = h.openRun(base(root));
  await first.runItems(items, async (it) => {
    if (it.id === 'c') throw new Error('boom');
    return { n: 1 };
  });
  first.finish(items.map((i) => i.id));

  const calls = [];
  const second = h.openRun(base(root, { resumeDir: first.dir }));
  assert.equal(second.resumed, true);
  const stats = await second.runItems(items, async (it) => {
    calls.push(it.id);
    return { n: 2 };
  });
  assert.deepEqual(calls, ['c']);
  assert.equal(stats.skipped, 2);
  const r = second.finish(items.map((i) => i.id));
  assert.equal(r.status, 'complete');
  assert.equal(second.manifest.segments.length, 2);
  assert.equal(second.getItem('a').n, 1);
});

test('resume refuses a changed config, dataset, model or prompt', () => {
  const root = tmp();
  const first = h.openRun(base(root));
  for (const change of [{ flags: { a: 2 } }, { models: { m: 'y@1' } }, { prompts: { p: 'h2' } }, { dataset: { ...dataset, sha256: 'zzz' } }]) {
    assert.throws(() => h.openRun(base(root, { resumeDir: first.dir, ...change })), /cannot resume/);
  }
});

test('a dataset without a hash is rejected: no dataset version, no result', () => {
  assert.throws(() => h.openRun(base(tmp(), { dataset: { path: 'x' } })), /dataset/);
  assert.throws(() => h.openRun(base(tmp(), { goal: '../escape' })), /goal/);
});

test('validateManifest flags an unfinished run', () => {
  const run = h.openRun(base(tmp()));
  assert.ok(h.validateManifest(run.manifest).some((p) => /endedAt/.test(p)));
});

test('hashFiles changes when a prompt file changes', () => {
  const dir = tmp();
  const f = path.join(dir, 'p.txt');
  fs.writeFileSync(f, 'one');
  const a = h.hashFiles([f], dir);
  fs.writeFileSync(f, 'two');
  assert.notDeepEqual(a, h.hashFiles([f], dir));
  assert.equal(h.hashFiles(['nope.txt'], dir)['nope.txt'], 'missing');
});

test('describeDataset counts jsonl rows and hashes content', () => {
  const f = path.join(tmp(), 'd.jsonl');
  fs.writeFileSync(f, '{"id":1}\n{"id":2}\n');
  const d = h.describeDataset(f, { version: 'v9' });
  assert.equal(d.rows, 2);
  assert.equal(d.version, 'v9');
  assert.equal(d.sha256.length, 64);
});

test('splits: held-out is refused unless explicitly allowed; labels are normalised', () => {
  const rows = [{ id: 1, split: 'dev' }, { id: 2, split: 'development' }, { id: 3, split: 'held_out' }, { id: 4, split: 'heldout' }];
  assert.deepEqual(splits.selectSplit(rows, 'dev').map((r) => r.id), [1, 2]);
  assert.throws(() => splits.selectSplit(rows, 'heldout'), /held-out/);
  assert.throws(() => splits.selectSplit(rows, 'all'), /held-out/);
  assert.deepEqual(splits.selectSplit(rows, 'held_out', { allowHeldout: true }).map((r) => r.id), [3, 4]);
  assert.throws(() => splits.normalizeSplit('val'), /unknown split/);
});

test('splits: a video in both splits is a leak', () => {
  const ok = [{ id: 1, fixtureId: 'v1', split: 'dev' }, { id: 2, fixtureId: 'v1', split: 'dev' }, { id: 3, fixtureId: 'v2', split: 'heldout' }];
  assert.deepEqual(splits.assertVideoLevelSplit(ok).videos, { dev: 1, heldout: 1 });
  assert.throws(() => splits.assertVideoLevelSplit([...ok, { id: 4, fixtureId: 'v1', split: 'heldout' }]), /both splits: v1/);
});

test('the committed retrieval dataset is split by video', () => {
  const f = path.join(h.REPO_ROOT, 'eval', 'rag', 'datasets', 'rag-diverse-v1.jsonl');
  const rows = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const { videos } = splits.assertVideoLevelSplit(rows);
  assert.ok(videos.dev > 0 && videos.heldout > 0);
});
