'use strict';
/** The labelling page keeps progress across closing and reopening the browser, and exports what was labelled.
 *  Drives a real headless Chrome through its debugging pipe (no extra packages); skipped when Chrome is not installed.
 *  Data is synthetic: no held-out text is involved.   node --test eval/human_calibration/page.test.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { renderPage } = require('./build_page.cjs');

const CHROME = process.env.CHROME || ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((b) => { try { cp.execFileSync(b, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } });

const DATA = { format: 'velora-human-calibration-page-v1', sampleSha256: 'test', items: [
  { itemId: 'HC-001', question: 'What colour is the door?', answer: 'The door is red.', citations: [{ n: 1, title: 'Demo video', type: 'TRANSCRIPT', start: 1, end: 5, text: '[1s-5s] the red door opens' }],
    claims: ['The door is red.', 'The door opens.'], nuggets: [{ id: 'n1', text: 'The door is red.' }, { id: 'n2', text: 'It is wooden.' }] },
  { itemId: 'HC-002', question: 'Who speaks first?', answer: '', citations: [], claims: [], nuggets: [{ id: 'n1', text: 'A man speaks first.' }] },
  { itemId: 'HC-003', question: 'What is on the wall <b>?', answer: 'A poster & a clock.', citations: [], claims: ['A poster is on the wall.'], nuggets: [{ id: 'n1', text: 'A poster is on the wall.' }] },
] };

class Chrome {
  constructor(profile) {
    this.next = 1; this.waiting = new Map(); this.events = []; this.buffer = '';
    this.child = cp.spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-pipe', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    this.child.stdio[4].on('data', (d) => {
      this.buffer += d.toString('utf8');
      let i; while ((i = this.buffer.indexOf('\0')) >= 0) { const msg = JSON.parse(this.buffer.slice(0, i)); this.buffer = this.buffer.slice(i + 1); this.onMessage(msg); }
    });
    this.exited = new Promise((r) => this.child.on('exit', r));
  }
  onMessage(m) { if (m.id && this.waiting.has(m.id)) { const w = this.waiting.get(m.id); this.waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); } else this.events.push(m); }
  send(method, params = {}, sessionId) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`); });
  }
  async open(url) {
    const { targetInfos } = await this.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page');
    const { sessionId } = await this.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    this.session = sessionId;
    await this.send('Browser.setDownloadBehavior', { behavior: 'deny' }); // the export button must not write into the real Downloads folder
    await this.send('Page.enable', {}, sessionId);
    await this.send('Page.navigate', { url }, sessionId);
    for (let i = 0; i < 100; i++) { if ((await this.eval('document.readyState')) === 'complete' && (await this.eval('location.href')) === url) return; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error('page did not load');
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, this.session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async key(k) { for (const type of ['keyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key: k, text: type === 'keyDown' ? k : undefined }, this.session); }
  async close() { try { await this.send('Browser.close'); } catch { /* the pipe closes with the browser */ } await Promise.race([this.exited, new Promise((r) => setTimeout(r, 8000))]); this.child.kill('SIGKILL'); }
}

test('labelling page: label, close the browser, reopen, continue, export', { skip: !CHROME && 'Chrome not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-page-'));
  const file = path.join(dir, 'labelling.html');
  const { html, dataSha } = renderPage(DATA);
  fs.writeFileSync(file, html);
  const url = `file://${file}`;
  const profile = path.join(dir, 'profile');

  let b = new Chrome(profile);
  await b.open(url);
  assert.match(await b.eval("document.getElementById('banner').textContent"), /labeller id/i);
  await b.eval("(() => { const i = document.getElementById('labeller'); i.value = 'T'; i.dispatchEvent(new Event('change')); })()");
  // item 1: claims supported / not supported, nuggets present / absent, acceptable no
  for (const k of ['1', '2', '1', '3', '2']) await b.key(k);
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^1 of 3 items finished/);
  assert.ok(await b.eval("document.body.innerText.includes('What colour is the door?')"));
  await b.key('n');
  // item 2 has no claims: one nugget answered, the overall left open
  await b.key('3');
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^1 of 3 items finished · now on item 2/);
  // escaped text, not interpreted as HTML
  await b.key('n');
  assert.equal(await b.eval("document.querySelector('.q').textContent"), 'What is on the wall <b>?');
  assert.equal(await b.eval("document.querySelectorAll('.q b').length"), 0);
  await b.close();

  b = new Chrome(profile); // a new browser process on the same profile
  await b.open(url);
  assert.equal(await b.eval("document.getElementById('labeller').value"), 'T');
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^1 of 3 items finished · now on item 3/);
  await b.key('p'); // back to item 2: its nugget answer survived, the overall is the open row
  assert.equal(await b.eval("document.querySelectorAll('.row')[0].querySelector('.opt.on')?.textContent.trim()"), '3Absent');
  await b.key('2'); // acceptable: no
  await b.key('n'); // item 3
  for (const k of ['2', '1', '1']) await b.key(k);
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^3 of 3 items finished/);
  await b.eval("document.getElementById('export').click()");
  const doc = await b.eval('window.__lastExport');
  assert.equal(doc.format, 'velora-human-calibration-labels-v1');
  assert.equal(doc.labeller, 'T');
  assert.equal(doc.pageDataSha256, dataSha);
  assert.equal(doc.complete, 3);
  assert.deepEqual(doc.labels.map((l) => l.itemId), ['HC-001', 'HC-002', 'HC-003']);
  assert.deepEqual(doc.labels[0].claims, ['supported', 'not_supported']);
  assert.deepEqual(doc.labels[0].nuggets, { n1: 'present', n2: 'absent' });
  assert.equal(doc.labels[0].acceptable, 'no');
  assert.deepEqual(doc.labels[1].claims, []);
  assert.deepEqual(doc.labels[1].nuggets, { n1: 'absent' });
  assert.equal(doc.labels[1].acceptable, 'no');
  assert.deepEqual(doc.labels[2].claims, ['not_supported']);
  assert.deepEqual(doc.labels[2].nuggets, { n1: 'present' });
  assert.equal(doc.labels[2].acceptable, 'yes');
  await b.close();

  // a browser that forgot everything: Import JSON restores the progress
  b = new Chrome(path.join(dir, 'profile-fresh'));
  await b.open(url);
  await b.eval(`(async () => { const f = new File([${JSON.stringify(JSON.stringify(doc))}], 'labels-T.json'); const dt = new DataTransfer(); dt.items.add(f);
    const i = document.getElementById('importfile'); i.files = dt.files; i.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 300)); })()`);
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^3 of 3 items finished/);
  await b.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('labelling page, single-labeller packet: the id is fixed to B, progress survives, export carries B and the packet hash', { skip: !CHROME && 'Chrome not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-page-b-'));
  const file = path.join(dir, 'labelling-B.html');
  const data = { ...DATA, onlyLabeller: 'B', packetTitle: 'Velora answer labelling, second labeller', items: [DATA.items[2], DATA.items[0]] };
  const { html, dataSha } = renderPage(data);
  fs.writeFileSync(file, html);
  const url = `file://${file}`;
  const profile = path.join(dir, 'profile');
  let b = new Chrome(profile);
  await b.open(url);
  assert.equal(await b.eval("document.getElementById('labeller').value"), 'B');
  assert.equal(await b.eval("document.getElementById('labeller').readOnly"), true);
  assert.equal(await b.eval("document.querySelector('header h1').textContent"), 'Velora answer labelling, second labeller');
  assert.equal(await b.eval("document.getElementById('banner').hidden"), true); // no "enter your labeller id" prompt
  await b.eval("(() => { const i = document.getElementById('labeller'); i.value = 'X'; i.dispatchEvent(new Event('change')); })()");
  assert.equal(await b.eval("document.getElementById('labeller').value"), 'B'); // cannot be changed
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^0 of 2 items/);
  for (const k of ['2', '1', '1']) await b.key(k); // first item of the packet is HC-003 (one claim, one key point)
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^1 of 2 items finished/);
  await b.key('n');
  await b.close();
  b = new Chrome(profile);
  await b.open(url);
  assert.match(await b.eval("document.getElementById('progress').textContent"), /^1 of 2 items finished · now on item 2/);
  for (const k of ['1', '2', '1', '3', '2']) await b.key(k);
  await b.eval("document.getElementById('export').click()");
  const doc = await b.eval('window.__lastExport');
  assert.equal(doc.labeller, 'B');
  assert.equal(doc.pageDataSha256, dataSha);
  assert.equal(doc.items, 2);
  assert.equal(doc.complete, 2);
  assert.deepEqual(doc.labels.map((l) => l.itemId), ['HC-003', 'HC-001']);
  // another labeller's export is refused by the packet page
  await b.eval(`(async () => { const f = new File([${JSON.stringify(JSON.stringify({ ...doc, labeller: 'A' }))}], 'labels-A.json'); const dt = new DataTransfer(); dt.items.add(f);
    const i = document.getElementById('importfile'); i.files = dt.files; i.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 300)); })()`);
  assert.match(await b.eval("document.getElementById('banner').textContent"), /packet is for labeller B only/);
  await b.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
