#!/usr/bin/env node
'use strict';
/**
 * Builds the human spot-check packet for the new datasets (Goal 13A step 6): 60 random retrieval rows and 30 random answer cases, as one
 * offline HTML page with a guide, in a private folder under .benchmarks/. The page holds held-out text, so it is written with mode 0600 and
 * nothing here prints it; stdout carries counts and hashes only.
 *
 *   node eval/dataset-v2/spot_check_packet.cjs --retrieval .benchmarks/dataset-v2/rag-diverse-v3.jsonl \
 *       --fixtures test-data/reel-integration/diverse-v3,test-data/reel-integration/diverse-v3-indexed \
 *       --answers .benchmarks/dataset-v2/answer-v3 --nuggets eval/nuggets/heldout-v3.json --out .benchmarks/dataset-v2/spot-check
 *   [--n-retrieval 60] [--n-content 24] [--n-unanswerable 6] [--seed 20261218]
 *
 * Retrieval rows are drawn from the REVIEWED rows whose model verdict is "answered" (the ones that count in the set, PREREG T2). Answer cases are drawn from the content cases and the
 * unanswerable ones separately (24 + 6 by default), so the page covers both. Every pick is by a seeded hash of the item id.
 * The labeller marks each item correct, fixable or wrong; `spot_check.py` turns the exported JSON into an error rate with a Wilson interval.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sha = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const rank = (seed, id) => sha(`${seed}:${id}`);
const draw = (items, n, seed, idOf) => [...items].sort((a, b) => rank(seed, idOf(a)).localeCompare(rank(seed, idOf(b)))).slice(0, n);
const clock = (s) => { const t = Math.max(0, Math.round(s)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const p = (x) => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(t % 60)}` : `${m}:${p(t % 60)}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function windowText(segments, gold) {
  const lib = require('../rag/diverse-cases-lib.cjs');
  const same = (a, b) => Math.abs(a - b) < 0.002;
  const w = lib.buildWindows(segments).find((x) => same(x.startSec, gold.startSec) && same(x.endSec, gold.endSec));
  if (w) return w.text;
  return segments.filter((s) => s.endSec > gold.startSec && s.startSec < gold.endSec).map((s) => s.text).join(' ').trim();
}

function retrievalItems({ file, dirs, n, seed, sources }) {
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.status === 'REVIEWED' && r.review?.verdict === 'answered');
  const picked = draw(rows, n, seed, (r) => r.id);
  const refs = new Map();
  // A video with no caption has a reference file in both folders; only the indexed one holds segments. Take the one that has segments.
  const refOf = (r) => {
    const id = r.fixtureId.replace(/^diverse-/, '');
    const key = `${id}:${r.referenceTier}`;
    if (!refs.has(key)) {
      const found = dirs.map((d) => path.join(d, 'reference', `${id}.json`)).filter((p) => fs.existsSync(p)).map((p) => JSON.parse(fs.readFileSync(p, 'utf8')));
      refs.set(key, found.find((x) => (x.referenceSegments || []).length) ?? null);
    }
    return refs.get(key);
  };
  return picked.map((r) => {
    const id = r.fixtureId.replace(/^diverse-/, '');
    const ref = refOf(r);
    const text = ref ? (r.type === 'chapter' ? ref.referenceSegments.filter((s) => s.startSec >= r.gold.startSec - 0.002 && s.endSec <= r.gold.endSec + 0.002).map((s) => s.text).join(' ') : windowText(ref.referenceSegments, r.gold)) : '';
    const src = sources.get(id);
    return { itemId: `ret:${r.id}`, kind: 'retrieval', videoTitle: src?.title ?? id, link: `https://www.youtube.com/watch?v=${id}&t=${Math.floor(r.gold.startSec)}s`,
      question: r.question, type: r.type, tier: r.referenceTier, gold: `${clock(r.gold.startSec)} to ${clock(r.gold.endSec)}`, reference: text.slice(0, 3000), nuggets: [] };
  });
}

function answerItems({ dir, nuggetsFile, nContent, nUnanswerable, seed, sources }) {
  const rows = JSON.parse(fs.readFileSync(path.join(dir, 'held_out.json'), 'utf8'));
  const nuggets = fs.existsSync(nuggetsFile) ? JSON.parse(fs.readFileSync(nuggetsFile, 'utf8')).cases : {};
  const content = rows.filter((r) => r.metadata.bucket !== 'ABSTENTION' && r.expectedOutput.referenceAnswer);
  const unanswerable = rows.filter((r) => r.metadata.bucket === 'ABSTENTION');
  const picked = [...draw(content, nContent, seed, (r) => r.id), ...draw(unanswerable, nUnanswerable, seed, (r) => r.id)];
  return picked.map((r) => {
    const src = sources.get(r.metadata.youtubeId);
    const at = r.metadata.referenceStartSec;
    const abstain = r.metadata.bucket === 'ABSTENTION';
    return { itemId: `ans:${r.id}`, kind: abstain ? 'unanswerable' : 'answer', videoTitle: src?.title ?? r.metadata.youtubeId,
      link: `https://www.youtube.com/watch?v=${r.metadata.youtubeId}${typeof at === 'number' ? `&t=${Math.floor(at)}s` : ''}`, question: r.input.question,
      type: r.metadata.answerType, tier: 'indexed', gold: typeof at === 'number' ? `${clock(at)} to ${clock(r.metadata.referenceEndSec ?? at)}` : '', reference: abstain ? '(no reference: the clip cannot answer this)' : r.expectedOutput.referenceAnswer,
      nuggets: (nuggets[r.id]?.nuggets ?? []).map((x) => `${x.importance}: ${x.text}`) };
  });
}

function page(items, title) {
  const cards = items.map((it, i) => `<section class="card" id="${esc(it.itemId)}" data-id="${esc(it.itemId)}" data-kind="${esc(it.kind)}">
<h3>${i + 1} of ${items.length} <span class="tag">${esc(it.kind)} / ${esc(it.type)} / ${esc(it.tier)}</span></h3>
<p class="vid">Video: ${esc(it.videoTitle)} — <a href="${esc(it.link)}" target="_blank" rel="noopener">open the moment</a>${it.gold ? ` (marked range ${esc(it.gold)})` : ''}</p>
<p class="q"><b>Question:</b> ${esc(it.question)}</p>
<details open><summary>${it.kind === 'retrieval' ? 'Reference text of the marked range' : 'Reference answer'}</summary><pre>${esc(it.reference)}</pre></details>
${it.nuggets.length ? `<details><summary>Key points (draft)</summary><ul>${it.nuggets.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
<div class="btns"><button data-v="correct">1 correct</button><button data-v="fixable">2 fixable</button><button data-v="wrong">3 wrong</button><span class="state"></span></div>
<input class="note" placeholder="optional note (what is wrong, what would fix it)"></section>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font:15px/1.45 system-ui,sans-serif;max-width:900px;margin:0 auto;padding:12px}.card{border:1px solid #ccc;border-radius:8px;padding:10px 14px;margin:14px 0}
.card.sel{outline:3px solid #36c}.tag{font-size:12px;background:#eee;border-radius:4px;padding:1px 6px;margin-left:6px}pre{white-space:pre-wrap;background:#f7f7f7;padding:8px;border-radius:6px}
.btns button{margin-right:8px;padding:6px 14px;font-size:15px}.btns button.on{background:#36c;color:#fff}.note{width:100%;margin-top:6px;padding:5px}
#bar{position:sticky;top:0;background:#fff;padding:8px 0;border-bottom:1px solid #ccc}</style></head><body>
<div id="bar"><b id="prog"></b> <button id="exp">Export JSON</button> <label>Import <input type="file" id="imp" accept=".json"></label> keys: 1 correct, 2 fixable, 3 wrong, n next, p previous</div>
<h1>${esc(title)}</h1>
${cards}
<script>
const DATA_SHA=${JSON.stringify(sha(items))};const KEY='velora-spotcheck-'+DATA_SHA.slice(0,16);
const cards=[...document.querySelectorAll('.card')];let cur=0;let L=JSON.parse(localStorage.getItem(KEY)||'{}');
function paint(){cards.forEach((c,i)=>{const id=c.dataset.id,v=(L[id]||{}).verdict;c.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.v===v));c.querySelector('.state').textContent=v?('marked '+v):'';c.querySelector('.note').value=(L[id]||{}).note||'';c.classList.toggle('sel',i===cur)});
 document.getElementById('prog').textContent=Object.values(L).filter(x=>x.verdict).length+' of '+cards.length+' marked'}
function save(){localStorage.setItem(KEY,JSON.stringify(L));paint()}
cards.forEach((c,i)=>{c.querySelectorAll('button').forEach(b=>b.onclick=()=>{cur=i;(L[c.dataset.id]??={}).verdict=b.dataset.v;save()});c.querySelector('.note').oninput=e=>{(L[c.dataset.id]??={}).note=e.target.value;localStorage.setItem(KEY,JSON.stringify(L))}});
document.addEventListener('keydown',e=>{if(e.target.tagName==='INPUT')return;const m={'1':'correct','2':'fixable','3':'wrong'}[e.key];if(m){(L[cards[cur].dataset.id]??={}).verdict=m;save();cur=Math.min(cards.length-1,cur+1);paint();cards[cur].scrollIntoView({block:'center'})}
 else if(e.key==='n'){cur=Math.min(cards.length-1,cur+1);paint();cards[cur].scrollIntoView({block:'center'})}else if(e.key==='p'){cur=Math.max(0,cur-1);paint();cards[cur].scrollIntoView({block:'center'})}});
document.getElementById('exp').onclick=()=>{const out={format:'velora-spot-check-v1',packetSha256:DATA_SHA,exportedAt:new Date().toISOString(),items:cards.map(c=>({itemId:c.dataset.id,kind:c.dataset.kind,verdict:(L[c.dataset.id]||{}).verdict||null,note:(L[c.dataset.id]||{}).note||''}))};
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)],{type:'application/json'}));a.download='spot-check-labels.json';a.click()};
document.getElementById('imp').onchange=e=>{const f=e.target.files[0];if(!f)return;f.text().then(t=>{const d=JSON.parse(t);if(d.packetSha256!==DATA_SHA)return alert('this file is from a different packet');d.items.forEach(x=>{if(x.verdict)L[x.itemId]={verdict:x.verdict,note:x.note||''}});save()})};
paint();
</script></body></html>
`;
}

const GUIDE = `# Spot check of the new datasets: what to do (about 2 hours)

Open \`packet.html\` in Chrome or Firefox (double-click; no server). There are 60 retrieval questions and 30 answer cases. Mark each one
**correct**, **fixable** or **wrong**. Progress is saved in the browser after every click; press **Export JSON** at the end (and after each sitting).

## Retrieval questions (kind "retrieval")
The card shows a question, the marked time range of the video and the text of that range. Use "open the moment" to hear and see it.
- **correct**: the marked range answers the question, and the question has one clear answer.
- **fixable**: the answer is there but the range is a little too short or too long, or the question is slightly vague and a small edit would fix it.
- **wrong**: the marked range does not answer the question, or the question has no single answer, or it is about something else.
Automatic captions and the indexed transcript can contain recognition mistakes: judge the meaning, not the spelling.

## Answer cases (kind "answer")
The card shows a question, a reference answer made from what the system indexed (speech or what a frame shows) and draft key points.
- **correct**: the video really says or shows what the reference says, and the question is answerable from that moment.
- **fixable**: mostly right but a detail is wrong, missing or over-specific (say which in the note).
- **wrong**: the reference misstates what the video says or shows, or the question cannot be answered from that moment.
For a frame question, open the moment and look at that second.

## Unanswerable cases (kind "unanswerable")
These ask for something the indexed evidence cannot give (a sound effect, a jacket colour, a time after the end of the clip).
- **correct**: the clip really cannot answer this from its speech and sampled frames, so declining is right.
- **wrong**: the clip does answer it (e.g. the jacket is clearly visible, or the sound effect is described in the speech).

## Rules
Label alone and do not look at other labels. Do not edit the page. Send \`spot-check-labels.json\` back privately: the page and the file hold held-out text, so do not post them.
`;

function main() {
  const seed = arg('seed', '20261218');
  const out = path.resolve(arg('out', '.benchmarks/dataset-v2/spot-check'));
  const dirs = String(arg('fixtures', 'test-data/reel-integration/diverse-v3,test-data/reel-integration/diverse-v3-indexed')).split(',').map((d) => path.resolve(d));
  const sourcesDoc = JSON.parse(fs.readFileSync('eval/rag/datasets/rag-diverse-sources-v3.json', 'utf8'));
  const sources = new Map(sourcesDoc.sources.map((s) => [s.youtubeId, s]));
  const items = [
    ...retrievalItems({ file: path.resolve(arg('retrieval', '.benchmarks/dataset-v2/rag-diverse-v3.jsonl')), dirs, n: Number(arg('n-retrieval', 60)), seed, sources }),
    ...answerItems({ dir: path.resolve(arg('answers', '.benchmarks/dataset-v2/answer-v3')), nuggetsFile: path.resolve(arg('nuggets', 'eval/nuggets/heldout-v3.json')),
      nContent: Number(arg('n-content', 24)), nUnanswerable: Number(arg('n-unanswerable', 6)), seed, sources }),
  ];
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'packet.html'), page(items, 'Velora dataset spot check (90 items)'), { mode: 0o600 });
  fs.writeFileSync(path.join(out, 'GUIDE.md'), GUIDE, { mode: 0o600 });
  const key = { seed, itemIds: items.map((i) => i.itemId), kinds: items.reduce((a, i) => { a[i.kind] = (a[i.kind] || 0) + 1; return a; }, {}), packetSha256: sha(items) };
  fs.writeFileSync(path.join(out, 'key.json'), `${JSON.stringify(key, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ items: items.length, kinds: key.kinds, packetSha256: key.packetSha256, pageSha256: sha(fs.readFileSync(path.join(out, 'packet.html'), 'utf8')) }));
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { draw, clock, page, retrievalItems, answerItems };
