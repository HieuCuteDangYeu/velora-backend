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
