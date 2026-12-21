#!/usr/bin/env node
'use strict';
/**
 * Builds the offline page for labelling the 60 retrieval rows of the Goal 13A spot check, one card at a time, with the AI reviewer's draft answer
 * next to the marked range. The 60 rows are the same ones eval/dataset-v2/spot_check_packet.cjs draws (same seed, same ids). The export is the
 * `velora-spot-check-v1` file that eval/dataset-v2/spot_check.py reads. The page holds held-out text, so it is written with mode 0600 into the
 * git-ignored .benchmarks/ and nothing here prints it; stdout carries counts and hashes only.
 *
 *   node eval/dataset-v2/retrieval_review_page.cjs [--out .benchmarks/dataset-v2/spot-check]
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sha = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const embed = (x) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const HOWTO = `
<h2>How to label (about 1 minute per card)</h2>
<p>Each card is one retrieval question with the time range of the video that is supposed to answer it. You decide whether the question and the range are right.
The <b>draft answer</b> is what an AI reviewer wrote after reading that range: use it as a reading aid, <b>not as proof</b>. It can only see the range, so it will
sound fine even when the range is wrong. Check the range itself (the text below it, or open the video with <kbd>O</kbd>).</p>
<ul>
<li><b>correct</b> (<kbd>1</kbd>): the marked range answers the question, and the question has one clear answer.</li>
<li><b>fixable</b> (<kbd>2</kbd>): the answer is there but the range is a little too short or too long, or the question is slightly vague and a small edit fixes it.</li>
<li><b>wrong</b> (<kbd>3</kbd>): the range does not answer the question, the question has no single answer, or it is about something else.</li>
</ul>
<p>For fixable and wrong, tick the reasons that apply (they appear under the buttons) and write a note if it helps. Captions can contain recognition mistakes: judge the meaning, not the spelling.
Marking <i>correct</i> moves to the next unmarked card; marking fixable or wrong stays so you can add reasons, then press <kbd>N</kbd>. Press the same mark again to clear it.</p>
<p><b>Keys</b> (when not typing in a box): <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> mark · <kbd>N</kbd>/<kbd>→</kbd> next · <kbd>P</kbd>/<kbd>←</kbd> previous · <kbd>U</kbd> next unmarked · <kbd>O</kbd> open the video ·
<kbd>D</kbd> hide or show the draft answer · <kbd>R</kbd> hide or show the range text · <kbd>C</kbd> copy the card · <kbd>?</kbd> this help.</p>
<p>Label alone and do not look at other labels. Your marks are saved in this browser after every click. <i>Save progress</i> writes a file copy and <i>Load progress</i> reads it back.
When you finish, press <i>Export labels</i> and send <code>spot-check-labels.json</code> back privately: the page and the file hold held-out text, so do not post them.</p>`;

const CSS = `:root{--bg:#fff;--fg:#1c1c1c;--mut:#5b5b5b;--line:#cfcfcf;--card:#f6f6f6;--acc:#1f4fd8;--accfg:#fff;--bad:#a4161a;--ok:#12663a;--mid:#8a5a00}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#ececec;--mut:#a9a9a9;--line:#3d3d3d;--card:#202020;--acc:#7aa2ff;--accfg:#10131a;--bad:#ff8a8d;--ok:#6fdc9f;--mid:#f0c060}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
#bar{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 16px}.row{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
#stats,#pos{color:var(--mut);font-size:14px}#track{height:5px;background:var(--line);border-radius:3px;margin-top:6px}#bar-fill{height:5px;background:var(--acc);border-radius:3px;width:0}
button,select,input,textarea{font:inherit;color:inherit}button{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:6px 12px;min-height:38px;cursor:pointer}
button.primary{background:var(--acc);color:var(--accfg);border-color:var(--acc);font-weight:600}button[aria-pressed=true]{background:var(--acc);color:var(--accfg);border-color:var(--acc)}
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
label.file{cursor:pointer;border:1px solid var(--line);border-radius:6px;padding:6px 12px;background:var(--card)}label.file input{position:absolute;opacity:0;width:1px;height:1px}label.file:focus-within{outline:3px solid var(--acc)}
#help-panel{margin:12px 16px;padding:4px 18px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);max-width:1000px}kbd{border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 5px;font:13px ui-monospace,monospace;background:var(--bg)}
code{font:14px ui-monospace,monospace}main{padding:8px 16px 80px;max-width:1000px;margin:0 auto}h3{margin:16px 0 4px;font-size:14px;color:var(--mut);text-transform:uppercase;letter-spacing:.04em}
h3 a{text-transform:none;letter-spacing:0;font-size:15px;font-weight:600;margin-left:8px}h3 .pill{text-transform:none;letter-spacing:0}.meta{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}.pill{border:1px solid var(--line);border-radius:999px;padding:1px 10px;font-size:13px;background:var(--card)}
.pill.correct{color:var(--ok);border-color:var(--ok)}.pill.fixable{color:var(--mid);border-color:var(--mid)}.pill.wrong{color:var(--bad);border-color:var(--bad)}
#q{font-size:20px;margin:4px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--line);border-radius:6px;padding:10px;margin:4px 0;font-family:inherit;font-size:15px;max-height:340px;overflow:auto}
.draft pre{border-left:4px solid var(--acc)}.sub{color:var(--mut);font-size:14px}#verdicts{display:flex;gap:10px;margin:16px 0 8px}#verdicts button{font-size:17px;padding:8px 22px;font-weight:600}
#reasons{display:flex;flex-wrap:wrap;gap:6px}#reasons button{font-size:14px;min-height:32px;padding:3px 10px}#note{width:100%;margin-top:8px;padding:7px 9px;background:var(--bg);border:1px solid var(--line);border-radius:6px}
.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:16px 0}
#toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:var(--fg);color:var(--bg);padding:8px 16px;border-radius:8px;opacity:0;pointer-events:none;transition:opacity .2s}#toast.on{opacity:1}
@media (prefers-reduced-motion:reduce){#toast{transition:none}}`;

function buildPage(data, title = 'Retrieval review', extraScript = '') {
  const dataSha = sha(data.items);
  const ui = fs.readFileSync(path.join(__dirname, 'retrieval_review_ui.js'), 'utf8');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body>
<header id="bar"><div class="row">
<strong id="prog"></strong><span id="stats"></span><span id="pos"></span>
<label>Show <select id="filter"><option value="all">all cards</option><option value="unmarked">not marked yet</option><option value="marked">marked</option><option value="problems">fixable or wrong</option></select></label>
<label>Go to card <input id="jump" type="number" min="1" max="${data.items.length}" style="width:5em" aria-label="Go to card number"></label>
<span style="flex:1"></span>
<button id="help" type="button" aria-expanded="false" aria-controls="help-panel">How to label (?)</button>
<button id="save" type="button">Save progress</button><label class="file">Load progress<input id="load" type="file" accept=".json"></label>
<button id="export" type="button" class="primary">Export labels</button>
</div><div id="track"><div id="bar-fill"></div></div></header>
<section id="help-panel" hidden>${HOWTO}</section>
<main><article>
<div class="meta"><span class="pill" id="type"></span><strong id="video"></strong><span class="pill" id="state"></span></div>
<div class="sub"><span id="strat"></span> · <span id="lang"></span></div>
<h3>Question</h3><p id="q"></p>
<h3>Marked range <span id="range" class="pill"></span> <a id="moment" href="#" target="_blank" rel="noopener">Open the video</a></h3>
<div id="draftbox" class="draft"><h3>Draft answer from the AI reviewer (a reading aid, not proof)</h3><pre id="draft"></pre></div>
<div id="refbox"><h3>Text of the marked range</h3><pre id="ref"></pre></div>
<div id="verdicts" role="group" aria-label="Your mark"></div>
<div id="reasonbox" hidden><div class="sub">What is wrong? (tick all that apply)</div><div id="reasons" role="group" aria-label="Reasons"></div></div>
<input id="note" type="text" placeholder="note (optional): what is wrong, what would fix it" aria-label="Note">
<div class="actions"><button id="prev" type="button">← Previous</button><button id="next" type="button">Next →</button><button id="unmarked" type="button">Next not marked (U)</button>
<span style="flex:1"></span><button id="tdraft" type="button" aria-pressed="true">Draft answer (D)</button><button id="tref" type="button" aria-pressed="true">Range text (R)</button><button id="copy" type="button">Copy card (C)</button></div>
</article></main>
<div id="toast" role="status" aria-live="polite"></div>
<script>const DATA=${embed(data)};const DATA_SHA=${JSON.stringify(dataSha)};</script>
<script>${ui}</script>
${extraScript ? `<script>${extraScript}</script>\n` : ''}</body></html>
`;
}

const GUIDE = `# Labelling the 60 retrieval rows (about 1 hour)

Open \`retrieval-review.html\` in Chrome or Firefox (double-click; no server, nothing is uploaded). One card per retrieval question: the question, the marked range of the video,
the AI reviewer's draft answer and the text of the range. Mark each **correct**, **fixable** or **wrong** (keys 1, 2, 3). The "How to label" panel on the page repeats the rules and the keys.
The draft answer is a reading aid: it only sees the range, so it cannot tell you whether the range is the right one. Open the video (O) when in doubt.
When you are done press **Export labels** and send \`spot-check-labels.json\` back privately.
Then: \`python3 -B eval/dataset-v2/spot_check.py ~/Downloads/spot-check-labels.json --key .benchmarks/dataset-v2/spot-check/retrieval-key.json\`
`;

function loadReal() {
  const { retrievalItems } = require('./spot_check_packet.cjs');
  const sources = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/rag/datasets/rag-diverse-sources-v3.json'), 'utf8')).sources.map((s) => [s.youtubeId, s]));
  const file = path.join(ROOT, '.benchmarks/dataset-v2/rag-diverse-v3.jsonl');
  const rows = new Map(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [`ret:${r.id}`, r]));
  const dirs = ['test-data/reel-integration/diverse-v3', 'test-data/reel-integration/diverse-v3-indexed'].map((d) => path.join(ROOT, d));
  const picked = retrievalItems({ file, dirs, n: 60, seed: '20261218', sources });
  const items = picked.map((p) => {
    const r = rows.get(p.itemId);
    return { itemId: p.itemId, type: p.type, tier: p.tier, title: p.videoTitle, link: p.link, range: p.gold, question: p.question, reference: p.reference,
      draftAnswer: String(r.review?.note ?? ''), questionLanguage: r.questionLanguage, audioLanguage: r.audioLanguage, crossLingual: !!r.crossLingual,
      genre: r.stratum?.genre ?? '', audioCondition: r.stratum?.audioCondition ?? '', durationBand: r.stratum?.durationBand ?? '' };
  });
  return { items };
}

function main() {
  const out = path.resolve(ROOT, arg('out', '.benchmarks/dataset-v2/spot-check'));
  const data = loadReal();
  fs.mkdirSync(out, { recursive: true });
  const pageText = buildPage(data, 'Label the 60 retrieval rows (Goal 13A)');
  const packetSha256 = sha(data.items);
  const write = (name, text) => { const f = path.join(out, name); fs.rmSync(f, { force: true }); fs.writeFileSync(f, text, { mode: 0o600 }); };
  write('retrieval-review.html', pageText); write('RETRIEVAL-GUIDE.md', GUIDE);
  write('retrieval-key.json', `${JSON.stringify({ kinds: { retrieval: data.items.length }, itemIds: data.items.map((i) => i.itemId), packetSha256 }, null, 2)}\n`);
  console.log(JSON.stringify({ items: data.items.length, packetSha256, pageSha256: sha(pageText), out: path.relative(ROOT, out) }));
}

module.exports = { buildPage, GUIDE, sha };
if (require.main === module) main();
