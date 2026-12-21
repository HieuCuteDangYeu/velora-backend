'use strict';
// Unit tests of the pure functions and a headless-Chrome drive of the real retrieval review page, with invented data only.
// Run: node --test eval/dataset-v2/retrieval_review.test.cjs   (the browser part is skipped when no Chrome is installed)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ui = require('./retrieval_review_ui.js');
const { buildPage, sha } = require('./retrieval_review_page.cjs');

const mk = (n) => ({ itemId: `ret:r${n}`, type: 'detail', tier: 'auto-caption', title: `Invented video ${n}`, link: `https://example.invalid/v${n}`, range: '0:10 to 0:40', question: `Question ${n}?`,
  reference: `Range text ${n}.`, draftAnswer: `Draft answer ${n}.`, questionLanguage: 'en', audioLanguage: n === 2 ? 'vi' : 'en', crossLingual: n === 2, genre: 'vlog-travel', audioCondition: 'clean-speech', durationBand: 'under-3min' });
const items = [mk(1), mk(2), mk(3)];

test('summary, export and import round-trip, and the export is what spot_check.py reads', () => {
  const labels = { 'ret:r1': { verdict: 'correct', reasons: [], note: '' }, 'ret:r2': { verdict: 'fixable', reasons: ['long'], note: 'too long' } };
  const s = ui.summary(items, labels); assert.deepEqual([s.total, s.marked, s.correct, s.fixable, s.wrong], [3, 2, 1, 1, 0]);
  const doc = ui.exportDoc(items, labels, 'sha', new Date('2026-12-21T00:00:00Z'));
  assert.equal(doc.format, 'velora-spot-check-v1'); assert.equal(doc.items.length, 3); assert.ok(doc.items.every((i) => i.kind === 'retrieval'));
  assert.equal(doc.items[2].verdict, null);
  assert.deepEqual(ui.importLabels(doc, items, 'sha'), labels);
  assert.throws(() => ui.importLabels(doc, items, 'other'), /different packet/);
  assert.throws(() => ui.importLabels({ format: 'x' }, items, 'sha'), /not a spot-check/);
  assert.throws(() => ui.importLabels({ ...doc, items: [{ itemId: 'ret:r1', verdict: 'maybe' }] }, items, 'sha'), /bad verdict/);
  const tmp = path.join(os.tmpdir(), `rr-labels-${process.pid}.json`); fs.writeFileSync(tmp, JSON.stringify(doc));
  try {
    const py = spawnSync('python3', ['-B', path.join(__dirname, 'spot_check.py'), tmp, '--review', '/nonexistent'], { encoding: 'utf8' });
    assert.equal(py.status, 0, py.stderr); assert.match(py.stdout, /overall\s+marked\s+2/);
  } finally { fs.rmSync(tmp, { force: true }); }
});

test('the copied card holds the question, the range, the draft answer and my mark', () => {
  const t = ui.caseText(items[0], { verdict: 'wrong', note: 'about something else' });
  for (const part of ['Question 1?', '0:10 to 0:40', 'Draft answer 1.', 'Range text 1.', 'My mark: wrong (about something else)']) assert.ok(t.includes(part), part);
});

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const DRIVER = `(() => {
const out = []; const ok = (name, cond) => out.push([name, !!cond]);
const finish = (extra) => { document.body.insertAdjacentHTML('beforeend', '<pre id="__result"></pre>'); document.getElementById('__result').textContent = JSON.stringify({ out, ...extra }); };
window.addEventListener('error', (e) => { out.push(['page error: ' + e.message, false]); });
const $ = (id) => document.getElementById(id);
const key = (k, shift) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: !!shift, bubbles: true }));
const blobs = []; URL.createObjectURL = (b) => { blobs.push(b); return 'blob:t'; }; HTMLAnchorElement.prototype.click = function () {}; let confirmed = 0; window.confirm = () => { confirmed += 1; return true; };
ok('help is open on the first visit', !$('help-panel').hidden);
ok('first card shown with draft answer and range', $('q').textContent === 'Question 1?' && $('draft').textContent === 'Draft answer 1.' && $('range').textContent === '0:10 to 0:40' && $('prog').textContent === '0 of 3 marked');
ok('link opens the video at the start', $('moment').href.startsWith('https://example.invalid/v1') && $('moment').textContent.includes('0:10'));
ok('reason chips hidden until fixable or wrong', $('reasonbox').hidden);
key('1');
ok('1 marks correct and moves to the next unmarked card', $('q').textContent === 'Question 2?' && $('prog').textContent === '1 of 3 marked');
ok('cross-language is shown', $('lang').textContent.includes('cross-language'));
key('2');
ok('2 marks fixable and stays on the card, showing the reasons', $('q').textContent === 'Question 2?' && !$('reasonbox').hidden && $('state').textContent === 'Marked fixable');
document.querySelector('#reasons button[data-r=long]').click();
$('note').value = 'ends a sentence late'; $('note').dispatchEvent(new Event('input', { bubbles: true }));
key('d'); ok('d hides the draft answer', $('draftbox').hidden); key('d'); ok('d shows it again', !$('draftbox').hidden);
key('r'); ok('r hides the range text', $('refbox').hidden); key('r');
key('n'); ok('n goes to the next card', $('q').textContent === 'Question 3?');
key('p'); ok('p goes back and keeps reasons and note', $('q').textContent === 'Question 2?' && document.querySelector('#reasons button[data-r=long]').getAttribute('aria-pressed') === 'true' && $('note').value === 'ends a sentence late');
key('2'); ok('the same mark again clears it', $('state').textContent === 'Not marked yet' && $('prog').textContent === '1 of 3 marked');
key('3'); ok('3 marks wrong', $('state').textContent === 'Marked wrong' && $('stats').textContent === '1 correct · 0 fixable · 1 wrong');
ok('progress is saved in the browser', Object.keys(localStorage).some((k) => k.startsWith('velora-retrieval-review-')));
$('filter').value = 'problems'; $('filter').onchange({ target: $('filter') });
ok('the fixable-or-wrong filter shows only that card', $('q').textContent === 'Question 2?');
key('n'); ok('next stays inside the filter', $('q').textContent === 'Question 2?');
$('filter').value = 'unmarked'; $('filter').onchange({ target: $('filter') });
ok('the unmarked filter jumps to card 3', $('q').textContent === 'Question 3?');
$('filter').value = 'all'; $('filter').onchange({ target: $('filter') });
const copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { copied.push(t); return Promise.resolve(); } }, configurable: true });
key('c');
$('export').click();
key('1');
$('export').click();
Promise.all(blobs.map((b) => b.text())).then((t) => {
  ok('copy puts the card on the clipboard', copied.length === 1 && copied[0].includes('Draft answer 3.') && copied[0].includes('Question 3?'));
  ok('export asks first while a card is unmarked', confirmed === 1);
  const a = JSON.parse(t[0]); const b = JSON.parse(t[1]);
  ok('export has all 3 items with the marks, reasons and note', a.items.length === 3 && a.items[0].verdict === 'correct' && a.items[1].verdict === 'wrong' && a.items[1].note === 'ends a sentence late' && a.items[1].reasons[0] === 'long' && a.items[2].verdict === null);
  ok('a complete export does not ask', confirmed === 1 && b.items.every((x) => x.verdict));
  finish({ packetSha256: a.packetSha256, format: a.format });
});
})();`;

test('page in headless Chrome: keys, marks, reasons, filters, saved progress, copy and export', { skip: !CHROME && 'no Chrome installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retrieval-review-'));
  try {
    const file = path.join(dir, 'page.html'); fs.writeFileSync(file, buildPage({ items }, 'T', DRIVER));
    const r = spawnSync(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=8000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26 });
    const all = [...r.stdout.matchAll(/<pre id="__result">(.*?)<\/pre>/gs)].filter((x) => x[1]);
    const m = all[all.length - 1];
    assert.ok(m, `no result; chrome said: ${String(r.stderr).slice(0, 300)}`);
    const { out, packetSha256, format } = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    const failed = out.filter(([, ok]) => !ok).map(([n]) => n);
    assert.deepEqual(failed, [], `failed in the browser: ${failed.join(' | ')}`);
    assert.ok(out.length >= 20, `only ${out.length} checks ran`);
    assert.equal(format, 'velora-spot-check-v1'); assert.equal(packetSha256, sha(items));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
