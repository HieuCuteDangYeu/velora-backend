'use strict';
// Drives the real review page in headless Chrome (invented data only): keys, clicks, typing, filters, saved progress and the CSV export.
// Skipped when no Chrome is installed. Run: node --test eval/dataset-v2/nugget_review.browser.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildPage } = require('./nugget_review_page.cjs');
const { parseCsv, HEADER } = require('../judge_v2/nuggets.cjs');

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const data = {
  cases: [
    { id: 'c1', answerType: 'SCENE_DESCRIPTION', question: 'What is on screen?', title: 'Invented video', link: 'https://example.invalid/v', at: '1:05', reference: 'A red box.', source: '[1.0s–2.0s] a red box',
      nuggets: [{ id: 'n1', text: 'A box is shown', importance: 'vital' }, { id: 'n2', text: 'The box is red', importance: 'okay' }] },
    { id: 'c2', answerType: 'QUOTE', question: 'Quote, "please"', title: 'Invented video 2', link: 'https://example.invalid/w', at: '', reference: 'Hello there.', source: '',
      nuggets: [{ id: 'n1', text: 'Hello there', importance: 'vital' }] },
  ],
};

// runs inside the page after the UI script; leaves its findings in <pre id="__result">
const DRIVER = `(() => {
const out = []; const ok = (name, cond) => out.push([name, !!cond]);
window.addEventListener('error', (e) => out.push(['page error: ' + e.message, false]));
const $ = (id) => document.getElementById(id);
const key = (k, code, shift) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: code || '', shiftKey: !!shift, bubbles: true }));
const blobs = []; URL.createObjectURL = (b) => { blobs.push(b); return 'blob:test'; }; HTMLAnchorElement.prototype.click = function () {}; window.confirm = () => true; window.alert = (m) => out.push(['alert: ' + m, false]);
ok('help panel opens on the first visit', !$('help-panel').hidden);
ok('first case is shown', $('q').textContent === 'What is on screen?' && $('prog').textContent === '0 of 2 reviewed');
ok('link goes to the moment', $('moment').href.startsWith('https://example.invalid/v') && $('moment').textContent.includes('1:05'));
ok('on-screen hint is shown for scene cases', $('hint').textContent.length > 0);
key('2', 'Digit2');
ok('key 2 deletes key point 2', document.querySelectorAll('.nug.gone').length === 1 && document.querySelectorAll('.nug .tag')[1].textContent === 'deleted');
key('!', 'Digit1', true);
ok('shift+1 switches key point 1 to okay', document.querySelector('.nug .imp button.okay').getAttribute('aria-pressed') === 'true');
const ta = document.querySelector('.nug textarea'); ta.value = 'A box is shown, "centre"'; ta.dispatchEvent(new Event('input', { bubbles: true }));
ok('typing marks the key point edited and updates the counts', document.querySelectorAll('.nug .tag')[0].textContent === 'edited' && $('stats').textContent.startsWith('1 edited · 1 deleted'));
key('+', 'Equal', true);
ok('+ adds a key point and focuses it', document.querySelectorAll('.nug').length === 3 && document.activeElement && document.activeElement.tagName === 'TEXTAREA');
document.activeElement.value = 'The box is on a table'; document.activeElement.dispatchEvent(new Event('input', { bubbles: true }));
document.activeElement.blur();
key('f', 'KeyF'); $('note').value = 'frame shows a blue box'; $('note').dispatchEvent(new Event('input', { bubbles: true }));
ok('f flags the case', $('flag').checked && $('stats').textContent.includes('1 flagged'));
key('a', 'KeyA');
ok('a approves and moves to the next case', $('q').textContent.startsWith('Quote, ') && $('prog').textContent === '1 of 2 reviewed');
key('p', 'KeyP');
ok('p goes back and keeps the edits', document.querySelectorAll('.nug').length === 3 && $('reviewed').textContent === 'Approved' && $('note').value === 'frame shows a blue box');
ok('progress is saved in the browser', Object.keys(localStorage).some((k) => k.startsWith('velora-nugget-review-')));
$('filter').value = 'pending'; $('filter').onchange({ target: $('filter') });
ok('the pending filter jumps to the next case not approved', $('q').textContent.startsWith('Quote, '));
$('filter').value = 'changed'; $('filter').onchange({ target: $('filter') });
key('n', 'KeyN');
ok('the changed filter keeps only the changed case', $('q').textContent === 'What is on screen?' || document.getElementById('toast').textContent.includes('No more'));
$('filter').value = 'all'; $('filter').onchange({ target: $('filter') });
$('export').click();
Promise.all(blobs.map((b) => b.text())).then((t) => {
  ok('export made a CSV', t.length === 1 && t[0].startsWith('"case_id"'));
  document.body.insertAdjacentHTML('beforeend', '<pre id="__result"></pre>');
  $('__result').textContent = JSON.stringify({ out, csv: t[0] || '' });
});
})();`;

test('review page in headless Chrome: keys, edits, flags, filters, saved progress and the CSV export', { skip: !CHROME && 'no Chrome installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nugget-review-'));
  try {
    const file = path.join(dir, 'page.html'); fs.writeFileSync(file, buildPage(data, 'T', DRIVER));
    const r = spawnSync(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=8000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26 });
    // the driver's own source also contains the tag text, so take the last match: the element it created
    const all = [...r.stdout.matchAll(/<pre id="__result">(.*?)<\/pre>/gs)].filter((x) => x[1]);
    const m = all[all.length - 1];
    assert.ok(m, `the page produced no result; chrome said: ${String(r.stderr).slice(0, 300)}`);
    const text = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const { out, csv } = JSON.parse(text);
    const failed = out.filter(([, ok]) => !ok).map(([n]) => n);
    assert.deepEqual(failed, [], `failed in the browser: ${failed.join(' | ')}`);
    assert.ok(out.length >= 14, `only ${out.length} checks ran`);
    // the exported CSV is what the importer accepts, with the edits in it
    const rows = parseCsv(csv); assert.equal(rows.shift().join(','), HEADER.join(','));
    const idx = Object.fromEntries(HEADER.map((h, i) => [h, i]));
    assert.deepEqual(rows.map((x) => [x[idx.case_id], x[idx.nugget_id], x[idx.importance], x[idx.action]]),
      [['c1', 'n1', 'okay', 'keep'], ['c1', 'n2', 'okay', 'delete'], ['c1', 'a1', 'okay', 'keep'], ['c2', 'n1', 'vital', 'keep']]);
    assert.equal(rows[0][idx.nugget], 'A box is shown, "centre"');
    assert.equal(rows[0][idx.comment], 'FLAG: frame shows a blue box | edited');
    assert.equal(rows[3][idx.question], 'Quote, "please"');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
