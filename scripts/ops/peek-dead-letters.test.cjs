'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBody, parsePurgeFilter, shouldPurge } = require('./peek-dead-letters.cjs');

const optFrom = (args) => (name) => {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const flagFrom = (args) => (name) => args.includes(`--${name}`);
const filterFor = (args) => parsePurgeFilter(optFrom(args), flagFrom(args));

test('parseBody reads a bare job and a Nest envelope, and tolerates garbage', () => {
  const bare = { content: Buffer.from('{"reelId":"r1","jobId":"j1"}') };
  const wrapped = { content: Buffer.from('{"pattern":"p","data":{"reelId":"r2","jobId":"j2"}}') };
  assert.equal(parseBody(bare).jobId, 'j1');
  assert.equal(parseBody(wrapped).jobId, 'j2');
  assert.deepEqual(parseBody({ content: Buffer.from('not json') }), {});
});

test('purge needs exactly one of --job or --all', () => {
  assert.match(filterFor([]).error, /needs --job/);
  assert.match(filterFor(['--job=a', '--all']).error, /cannot be combined/);
  assert.match(filterFor(['--job=,']).error, /at least one job id/);
});

test('--job purges only the listed job ids', () => {
  const filter = filterFor(['--job=j1, j3']);
  assert.equal(filter.error, undefined);
  assert.equal(shouldPurge({ jobId: 'j1' }, filter), true);
  assert.equal(shouldPurge({ jobId: 'j3' }, filter), true);
  assert.equal(shouldPurge({ jobId: 'j2' }, filter), false);
  assert.equal(shouldPurge({}, filter), false);
});

test('--all purges every message that was fetched', () => {
  const filter = filterFor(['--all']);
  assert.equal(shouldPurge({ jobId: 'anything' }, filter), true);
  assert.equal(shouldPurge({}, filter), true);
});
