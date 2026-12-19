'use strict';
// Exercises the real CLI in a throwaway local clone, so the git tag it creates never touches the working repo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'freeze-'));
const run = (...args) => spawnSync('node', ['eval/freeze.cjs', ...args], { cwd: clone, encoding: 'utf8' });
const gitC = (...args) => execFileSync('git', args, { cwd: clone, encoding: 'utf8' }).trim();

test.before(() => {
  execFileSync('git', ['clone', '-q', '--local', '--no-checkout', REPO, clone]);
  gitC('checkout', '-q', 'HEAD');
  gitC('config', 'user.email', 'test@example.com');
  gitC('config', 'user.name', 'test');
});
test.after(() => fs.rmSync(clone, { recursive: true, force: true }));

test('freeze writes FROZEN.md and an annotated tag; --check passes straight after', () => {
  const r = run('--date', '20300101');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(gitC('tag', '--list', 'paper-freeze-20300101'), 'paper-freeze-20300101');
  const text = fs.readFileSync(path.join(clone, 'eval/FROZEN.md'), 'utf8');
  assert.match(text, /claude-haiku-5-5/);
  assert.match(text, /velora-rag-evaluation-v\d+/);
  assert.match(text, new RegExp(gitC('rev-parse', 'HEAD')));
  assert.equal(run('--check').status, 0);
});

test('a second freeze with the same tag is refused', () => {
  const r = run('--date', '20300101');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /already exists/);
});

test('editing a frozen prompt file is reported by --check', () => {
  const f = path.join(clone, 'apps/ai-service/src/application/use-cases/verifier-agent.use-case.ts');
  fs.appendFileSync(f, '\n// edited\n');
  const r = run('--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /verifier-agent\.use-case\.ts CHANGED/);
});

test('freezing with uncommitted tracked changes is refused', () => {
  const r = run('--date', '20300102');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /uncommitted/);
  assert.equal(gitC('tag', '--list', 'paper-freeze-20300102'), '');
});

test('--dry-run changes nothing', () => {
  const before = gitC('tag', '--list');
  const r = run('--dry-run', '--date', '20300103');
  assert.equal(r.status, 0);
  assert.equal(gitC('tag', '--list'), before);
});

test('a later freeze uses its own config, file and tag prefix and leaves the first valid', () => {
  fs.writeFileSync(path.join(clone, 'eval/later.config.json'), JSON.stringify({ extends: 'eval/freeze.config.json', datasets: [{ name: 'x', dir: 'eval/rag/datasets', only: ['rag-diverse-sources-v3.json'] }] }));
  const first = fs.readFileSync(path.join(clone, 'eval/FROZEN.md'), 'utf8');
  const r = run('--config', 'eval/later.config.json', '--out', 'eval/FROZEN-later.md', '--tag-prefix', 'paper-freeze-later-', '--date', '20300102', '--allow-dirty');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(gitC('tag', '--list', 'paper-freeze-later-20300102'), 'paper-freeze-later-20300102');
  assert.equal(run('--config', 'eval/later.config.json', '--out', 'eval/FROZEN-later.md', '--check').status, 0);
  assert.equal(fs.readFileSync(path.join(clone, 'eval/FROZEN.md'), 'utf8'), first, 'the first freeze file is untouched');
  assert.equal(gitC('tag', '--list', 'paper-freeze-20300101'), 'paper-freeze-20300101', 'the first tag is still there');
});

test('private held-out files: checked strictly when .benchmarks/ exists, reported as not verified when the checkout has none', () => {
  const priv = path.join(clone, '.benchmarks/pv');
  fs.mkdirSync(priv, { recursive: true });
  fs.writeFileSync(path.join(priv, 'a.json'), '{"rows":1}\n');
  fs.writeFileSync(path.join(clone, 'eval/private.config.json'), JSON.stringify({ extends: 'eval/freeze.config.json', datasets: [{ name: 'private', dir: '.benchmarks/pv', only: ['a.json'] }] }));
  const args = ['--config', 'eval/private.config.json', '--out', 'eval/FROZEN-private.md'];
  assert.equal(run(...args, '--tag-prefix', 'paper-freeze-private-', '--date', '20300104', '--allow-dirty').status, 0);
  assert.equal(run(...args, '--check').status, 0, 'unchanged private file passes');
  fs.writeFileSync(path.join(priv, 'a.json'), '{"rows":2}\n');
  const drift = run(...args, '--check');
  assert.equal(drift.status, 1, 'a changed private file is drift when .benchmarks/ exists');
  assert.match(drift.stderr, /\.benchmarks\/pv\/a\.json CHANGED/);
  fs.rmSync(path.join(clone, '.benchmarks'), { recursive: true, force: true });
  const none = run(...args, '--check');
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /NOTE: .*not in this checkout/, 'the check says the private files were not verified');
  assert.doesNotMatch(none.stderr, /DRIFT/);
});

test('a tracked-file change is still drift when .benchmarks/ is absent', () => {
  const args = ['--config', 'eval/private.config.json', '--out', 'eval/FROZEN-private.md', '--check'];
  assert.equal(fs.existsSync(path.join(clone, '.benchmarks')), false);
  assert.equal(run(...args).status, 0);
  fs.appendFileSync(path.join(clone, 'apps/ai-service/src/application/use-cases/verifier-agent.use-case.ts'), '\n// edited again\n');
  const r = run(...args);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /verifier-agent\.use-case\.ts CHANGED/);
});
