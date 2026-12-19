'use strict';
// Tests of the nugget review page's logic and builder with invented text only (no held-out data). Run: node --test eval/dataset-v2/nugget_review.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./nugget_review_core.js');
const { buildPage } = require('./nugget_review_page.cjs');
const { parseCsv, HEADER } = require('../judge_v2/nuggets.cjs');

const fresh = () => ({
  cases: [
    { id: 'c1', answerType: 'QUOTE', question: 'What is said first?', nuggets: [{ id: 'n1', text: 'The speaker greets the room', importance: 'vital' }, { id: 'n2', text: 'It is a short greeting', importance: 'okay' }] },
    { id: 'c2', answerType: 'SEMANTIC_FACTS', question: 'Why, "exactly", is it done?\nExplain.', nuggets: [{ id: 'n1', text: 'Because of cost', importance: 'vital' }] },
  ],
});
// the checks nuggets.cjs importCsv makes, on a CSV text
function importerAccepts(data, csvText) {
  const rows = parseCsv(csvText); const head = rows.shift();
  assert.equal(head.join(','), HEADER.join(','));
  const idx = Object.fromEntries(HEADER.map((h, i) => [h, i])); const kept = {};
  for (const r of rows) {
    assert.ok(data.cases.some((c) => c.id === r[idx.case_id]), 'known case');
    const action = (r[idx.action] || 'keep').trim().toLowerCase(); assert.ok(['keep', 'delete'].includes(action));
    if (action === 'delete') continue;
    assert.ok(['vital', 'okay'].includes(r[idx.importance].trim().toLowerCase())); assert.ok(r[idx.nugget].trim());
    (kept[r[idx.case_id]] ??= []).push(r[idx.nugget]);
  }
  for (const c of data.cases) assert.ok(kept[c.id]?.length, `case ${c.id} keeps a nugget`);
  return { rows, idx, kept };
}

test('an untouched review exports every nugget as keep, in the importer format', () => {
  const data = fresh(); const state = R.blank();
  const { rows, idx } = importerAccepts(data, R.exportCsv(data, state));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r[idx.action]), ['keep', 'keep', 'keep']);
  assert.equal(rows[2][idx.question], 'Why, "exactly", is it done?\nExplain.', 'commas, quotes and newlines survive');
  assert.deepEqual(R.summary(data, state), { total: 2, reviewed: 0, flagged: 0, edited: 0, deleted: 0, added: 0, remaining: 2 });
});

test('edit, switch importance, delete, add and flag are all exported and counted', () => {
  const data = fresh(); const state = R.blank();
  R.setText(data, state, 'c1', 0, 'The speaker greets the room, "warmly"');
  R.setImportance(data, state, 'c1', 1, 'vital');
  R.toggleDelete(data, state, 'c1', 1);
  const k = R.addNugget(data, state, 'c1', 'vital'); R.setText(data, state, 'c1', k, 'A new fact');
  R.setFlag(data, state, 'c2', true, 'reference misstates the video');
  R.setReviewed(data, state, 'c1');
  const out = importerAccepts(data, R.exportCsv(data, state)); const { rows, idx } = out;
  assert.deepEqual(rows.map((r) => [r[idx.nugget_id], r[idx.action], r[idx.importance]]), [['n1', 'keep', 'vital'], ['n2', 'delete', 'vital'], ['a1', 'keep', 'vital'], ['n1', 'keep', 'vital']]);
  assert.equal(rows[0][idx.nugget], 'The speaker greets the room, "warmly"');
  assert.equal(rows[0][idx.comment], 'edited'); assert.equal(rows[2][idx.comment], 'added');
  assert.equal(rows[3][idx.comment], 'FLAG: reference misstates the video');
  assert.deepEqual(R.summary(data, state), { total: 2, reviewed: 1, flagged: 1, edited: 1, deleted: 1, added: 1, remaining: 1 });
});

test('restoring or reverting an edit stops counting it; removing an added nugget removes it', () => {
  const data = fresh(); const state = R.blank();
  R.toggleDelete(data, state, 'c1', 0); R.toggleDelete(data, state, 'c1', 0);
  R.setText(data, state, 'c1', 1, 'changed'); R.setText(data, state, 'c1', 1, 'It is a short greeting');
  const k = R.addNugget(data, state, 'c1'); R.toggleDelete(data, state, 'c1', k);
  assert.equal(R.summary(data, state).edited + R.summary(data, state).deleted + R.summary(data, state).added, 0);
  assert.equal(state.cases.c1.nuggets.length, 2);
  assert.equal(R.addNugget(data, state, 'c1'), 2); assert.equal(R.addNugget(data, state, 'c1'), 3);
  assert.deepEqual(state.cases.c1.nuggets.slice(2).map((n) => n.id), ['a1', 'a2']);
});

test('validate stops what the importer would refuse', () => {
  const data = fresh(); const state = R.blank();
  assert.deepEqual(R.validate(data, state), []);
  R.toggleDelete(data, state, 'c2', 0);
  assert.match(R.validate(data, state)[0], /case 2: every nugget is deleted/);
  R.toggleDelete(data, state, 'c2', 0); R.setText(data, state, 'c2', 0, '   ');
  assert.match(R.validate(data, state)[0], /case 2: an empty nugget/);
  R.setImportance(data, state, 'c2', 0, 'vital');
  assert.throws(() => R.setImportance(data, state, 'c2', 0, 'maybe'), /vital or okay/);
});

test('progress files round-trip and refuse another page\'s data', () => {
  const data = fresh(); const state = R.blank(); R.setText(data, state, 'c1', 0, 'x'); R.setReviewed(data, state, 'c1');
  const back = R.loadProgress('sha-a', R.saveProgress('sha-a', state));
  assert.deepEqual(back, state);
  assert.throws(() => R.loadProgress('sha-b', R.saveProgress('sha-a', state)), /different page/);
  assert.throws(() => R.loadProgress('sha-a', '{"format":"x"}'), /not a nugget review progress file/);
});

test('the built page embeds the data safely and carries the instructions', () => {
  const data = { cases: [{ ...fresh().cases[0], title: 'T </script><b>x</b>', link: 'https://example.invalid', at: '0:05', reference: 'ref </script>', source: 'src\u2028x' }] };
  const html = buildPage(data, 'T');
  assert.equal((html.match(/<\/script>/g) || []).length, 3, 'only the three script tags close; data cannot end one early');
  const m = /const DATA=(.*?);const DATA_SHA=/s.exec(html);
  assert.deepEqual(JSON.parse(m[1]), data);
  assert.match(html, /How to review/); assert.match(html, /Export CSV/); assert.match(html, /<html lang="en">/);
  assert.doesNotMatch(html, /src=|href="https?:\/\/(?!example)/, 'no external script or style');
});

test('caseText gives the question and key points as they are now; full adds the context', () => {
  const data = { cases: [{ ...fresh().cases[0], title: 'Invented video', link: 'https://example.invalid/v?t=5s', at: '0:05', reference: 'The speaker says hello.', source: '[0.0s-2.0s] hello' }] };
  const state = R.blank(); R.setText(data, state, 'c1', 0, 'The speaker greets everyone'); R.toggleDelete(data, state, 'c1', 1); R.setFlag(data, state, 'c1', true, 'check the video');
  const short = R.caseText(data, state, 'c1');
  assert.equal(short, 'Question:\nWhat is said first?\n\nKey points:\n1. [vital] The speaker greets everyone\n2. [okay] It is a short greeting  (marked for deletion)\n\nFlagged: the question or reference may be wrong (check the video)\n');
  assert.doesNotMatch(short, /Reference answer|Source text|Video:/);
  const full = R.caseText(data, state, 'c1', { full: true });
  assert.match(full, /^Case 1 of 1 \(quote\)\nVideo: Invented video\nLink \(moment 0:05\): https:\/\/example.invalid\/v\?t=5s\n\nQuestion:/);
  assert.match(full, /Reference answer:\nThe speaker says hello\./); assert.match(full, /Source text the reference was written from:\n\[0\.0s-2\.0s\] hello\n$/);
  assert.equal(R.caseText(data, R.blank(), 'c1').includes('marked for deletion'), false, 'an untouched case shows the extraction');
});
