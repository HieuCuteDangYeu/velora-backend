#!/usr/bin/env node
'use strict';
/**
 * Builds the offline page for reviewing the draft nuggets of the Goal 13A answer cases (eval/nuggets/heldout-v3.json).
 * One case at a time: question, reference answer, source text, a link to the moment, and the key points to keep, edit, delete or add.
 * "Export CSV" writes the file `node eval/judge_v2/nuggets.cjs --set heldout-v3 import <csv>` reads.
 *
 * The page holds held-out text, so it is written with mode 0600 into the git-ignored .benchmarks/ and nothing here prints it; stdout carries counts only.
 *
 *   node eval/dataset-v2/nugget_review_page.cjs [--out .benchmarks/dataset-v2/nugget-review]
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sha = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clock = (s) => { const t = Math.max(0, Math.round(s)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const p = (x) => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(t % 60)}` : `${m}:${p(t % 60)}`; };
// JSON inside a <script>: no "</script>" and no line separators that end a JS string early.
const embed = (x) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const HOWTO = `
<h2>How to review (about 1 minute per case)</h2>
<p>Each case has a <b>question</b>, a <b>reference answer</b> made from what the system indexed, and a list of <b>key points</b> (nuggets) that a correct answer has to contain.
The judge scores a model's answer against these key points, so a wrong or missing key point makes the scores wrong. Make each list right, then approve the case.</p>
<ol>
<li><b>Read</b> the question and the reference answer. For cases about what is <i>on screen</i> (scene description, multimodal facts) open the video at the link and look at the frames: the source text is a machine description.</li>
<li><b>Check every key point</b> against the reference:
 <ul>
 <li><b>Keep</b> it when it is one clear fact that the reference states.</li>
 <li><b>Edit</b> the wording when it is vague, mixes two facts, or has a wrong number, name, unit or negation. Split a mixed point: edit one half, add the other.</li>
 <li><b>Delete</b> it when the reference does not say it (never add outside knowledge), when it repeats another point, or when it only restates the question.</li>
 <li><b>Add</b> a point when a fact the question needs is missing.</li>
 </ul></li>
<li><b>Importance:</b> <i>vital</i> = the answer is wrong or incomplete without it; <i>okay</i> = useful but not required. Quote questions: the exact sentence is vital.</li>
<li><b>Flag</b> the case when the question or the reference itself is wrong (it misstates the video, or the question cannot be answered from that moment). Keep at least one key point, say why in the comment, and carry on: flagged cases are listed in the export's comment column.</li>
<li><b>Approve</b> (button or <kbd>A</kbd>) to save the case as reviewed and move to the next one that is not approved yet.</li>
</ol>
<p><b>Keys</b> (when not typing in a box): <kbd>A</kbd> approve and next · <kbd>N</kbd>/<kbd>→</kbd> next · <kbd>P</kbd>/<kbd>←</kbd> previous · <kbd>1</kbd>–<kbd>9</kbd> delete or restore key point k · <kbd>Shift</kbd>+<kbd>1</kbd>–<kbd>9</kbd> switch key point k between vital and okay ·
<kbd>+</kbd> add a key point · <kbd>C</kbd> copy the question and key points · <kbd>Shift</kbd>+<kbd>C</kbd> copy the full case · <kbd>F</kbd> flag · <kbd>S</kbd> show or hide the source text · <kbd>Esc</kbd> leave a text box · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> approve from inside a text box.</p>
<p><b>Need to ask someone (or a model) about a case?</b> <i>Copy question + key points</i> puts them on the clipboard as plain text, with your edits and any deletions marked; <i>Copy full case</i> adds the video link, the reference answer and the source text. Paste it wherever you ask.</p>
<p><b>Your work is saved in this browser after every change.</b> Use <i>Save progress</i> to keep a file copy (or to move to another browser) and <i>Load progress</i> to read it back.
When you finish press <i>Export CSV</i>, then run the import command in <code>GUIDE.md</code> next to this page.</p>`;

const CSS = `:root{--bg:#fff;--fg:#1c1c1c;--mut:#5b5b5b;--line:#cfcfcf;--card:#f6f6f6;--acc:#1f4fd8;--accfg:#fff;--bad:#a4161a;--ok:#12663a}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#ececec;--mut:#a9a9a9;--line:#3d3d3d;--card:#202020;--acc:#7aa2ff;--accfg:#10131a;--bad:#ff8a8d;--ok:#6fdc9f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
#bar{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 16px}
.row{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}#stats,#pos{color:var(--mut);font-size:14px}
#track{height:5px;background:var(--line);border-radius:3px;margin-top:6px}#bar-fill{height:5px;background:var(--acc);border-radius:3px;width:0}
button,select,input[type=text],input:not([type]),textarea{font:inherit;color:inherit}
button{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:6px 12px;min-height:36px;cursor:pointer}
button.primary,#approve{background:var(--acc);color:var(--accfg);border-color:var(--acc);font-weight:600}
button:disabled{opacity:.5;cursor:default}button:focus-visible,a:focus-visible,textarea:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
label.file{cursor:pointer;border:1px solid var(--line);border-radius:6px;padding:6px 12px;background:var(--card)}label.file input{position:absolute;opacity:0;width:1px;height:1px}
label.file:focus-within{outline:3px solid var(--acc)}
#help-panel{margin:12px 16px;padding:4px 18px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);max-width:1100px}
#help-panel li{margin:4px 0}kbd{border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 5px;font:13px ui-monospace,monospace;background:var(--bg)}code{font:14px ui-monospace,monospace}
#problems{margin:12px 16px;padding:8px 16px;border:2px solid var(--bad);border-radius:8px;max-width:1100px}
main{padding:8px 16px 80px;max-width:1300px;margin:0 auto}.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:20px}
@media (max-width:900px){.cols{grid-template-columns:1fr}}
h2{margin:8px 0}h3{margin:14px 0 4px;font-size:15px;color:var(--mut);text-transform:uppercase;letter-spacing:.04em}
.meta{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}.pill{border:1px solid var(--line);border-radius:999px;padding:1px 10px;font-size:13px;background:var(--card)}.pill.ok{color:var(--ok);border-color:var(--ok)}
#q{font-size:18px;margin:4px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--line);border-radius:6px;padding:10px;margin:4px 0;font-family:inherit;font-size:15px;line-height:1.45}
#src{max-height:340px;overflow:auto}summary{cursor:pointer;color:var(--mut)}#hint{color:var(--bad);margin:4px 0}
ol#nuggets{list-style:none;margin:0;padding:0}.nug{display:grid;grid-template-columns:24px auto minmax(0,1fr) 56px auto;gap:8px;align-items:start;padding:8px 0;border-bottom:1px solid var(--line)}
.num{font-weight:700;color:var(--mut);padding-top:6px;text-align:right}.imp{display:flex}.imp button{border-radius:0;padding:6px 10px;margin:0 -1px 0 0}.imp button:first-child{border-radius:6px 0 0 6px}.imp button:last-child{border-radius:0 6px 6px 0}
.imp button[aria-pressed=true]{background:var(--acc);color:var(--accfg);border-color:var(--acc);font-weight:600}
textarea{width:100%;resize:vertical;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:6px 8px;line-height:1.4;min-height:44px}
.gone textarea{text-decoration:line-through;color:var(--mut);background:var(--card)}.tag{font-size:12px;color:var(--mut);padding-top:9px}.gone .tag{color:var(--bad);font-weight:600}
.copyrow{margin:2px 0 6px}.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:14px 0}.flagrow{margin:10px 0}.flagrow input[type=text]{width:100%;margin-top:6px;padding:7px 9px;background:var(--bg);border:1px solid var(--line);border-radius:6px}
#toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:var(--fg);color:var(--bg);padding:8px 16px;border-radius:8px;opacity:0;pointer-events:none;transition:opacity .2s}#toast.on{opacity:1}
@media (prefers-reduced-motion:reduce){#toast{transition:none}}`;

function buildPage(data, title = 'Nugget review', extraScript = '') {
  const dataSha = sha(data);
  const core = fs.readFileSync(path.join(__dirname, 'nugget_review_core.js'), 'utf8');
  const ui = fs.readFileSync(path.join(__dirname, 'nugget_review_ui.js'), 'utf8');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body>
<header id="bar"><div class="row">
<strong id="prog"></strong><span id="stats"></span><span id="pos"></span>
<label>Show <select id="filter"><option value="all">all cases</option><option value="pending">not approved yet</option><option value="reviewed">approved</option><option value="changed">with changes</option><option value="flagged">flagged</option></select></label>
<label>Go to case <input id="jump" type="number" min="1" max="${data.cases.length}" style="width:5em" aria-label="Go to case number"></label>
<span style="flex:1"></span>
<button id="help" type="button" aria-expanded="false" aria-controls="help-panel">How to review (?)</button>
<button id="save" type="button">Save progress</button><label class="file">Load progress<input id="load" type="file" accept=".json"></label>
<button id="export" type="button" class="primary">Export CSV</button>
</div><div id="track"><div id="bar-fill"></div></div></header>
<section id="help-panel" hidden>${HOWTO}</section>
<section id="problems" role="alert" hidden></section>
<main><article>
<div class="meta"><span class="pill" id="type"></span><span id="video"></span> <a id="moment" href="#" target="_blank" rel="noopener">Open the video</a><span class="pill" id="reviewed"></span></div>
<div class="cols"><div>
<h3>Question</h3><p id="q"></p>
<h3>Reference answer</h3><pre id="ref"></pre><p id="hint"></p>
<details id="srcd" open><summary>Source text the reference was written from</summary><pre id="src"></pre></details>
</div><div>
<h3>Key points (nuggets)</h3>
<div class="actions copyrow"><button id="copy" type="button" title="Copies the question and the key points as plain text (C)">Copy question + key points (C)</button><button id="copy-full" type="button" title="Adds the video link, the reference answer and the source text (Shift+C)">Copy full case (Shift+C)</button></div>
<ol id="nuggets"></ol>
<div class="actions"><button id="add" type="button">+ Add a key point</button></div>
<div class="flagrow"><label><input type="checkbox" id="flag"> Flag this case: the question or the reference looks wrong</label><input type="text" id="note" placeholder="comment (optional): what is wrong, or what you changed" aria-label="Comment on this case"></div>
<div class="actions"><button id="prev" type="button" data-nav>← Previous</button><button id="approve" type="button">Approve and go to next (A)</button><button id="next" type="button" data-nav>Next →</button></div>
</div></div></article></main>
<div id="toast" role="status" aria-live="polite"></div>
<script>${core}</script>
<script>const DATA=${embed(data)};const DATA_SHA=${JSON.stringify(dataSha)};</script>
<script>${ui}</script>
${extraScript ? `<script>${extraScript}</script>\n` : ''}</body></html>
`;
}

const GUIDE = (counts) => `# Reviewing the draft nuggets of the Goal 13A answer cases

Open \`review.html\` in Chrome or Firefox (double-click; no server, nothing is uploaded). It has ${counts.cases} cases and ${counts.nuggets} draft key points
("nuggets"), made by the frozen nugget prompt from each case's reference answer. Plan on about 1 minute per case; your work is saved in the browser after every change.
The "How to review" panel at the top of the page repeats the rules and the keyboard shortcuts.

## What a good key point is
One short, self-contained fact that a correct answer has to contain, in plain words, with numbers, names, units and negation exactly as the reference has them.
- **vital**: the answer is wrong or incomplete without it. **okay**: useful but not required.
- Use only what the reference says. A fact the reference does not state is deleted, even when it is true.
- A case normally has 3 to 10 key points; fewer is fine when the reference holds few facts. Never pad.

## Per case
1. Read the question and the reference. For on-screen cases (scene description, multimodal facts) open the video at the link and look at the frames.
2. For each key point: keep it, edit the wording, switch vital/okay, delete it, or add a missing one.
3. Flag the case when the question or the reference itself is wrong (and say why in the comment). Keep at least one key point, because the import needs one.
4. To ask someone about a case, use **Copy question + key points** (C) or **Copy full case** (Shift+C): plain text, with your edits, ready to paste.
5. Approve (button or A). The page moves to the next case that is not approved yet.

## When you are done
1. Press **Export CSV**. The browser saves \`heldout-v3.review.edited.csv\` (normally in Downloads). Unapproved cases are exported exactly as extracted.
2. Import it (this marks the nuggets "reviewed"; nothing is frozen yet):
   \`\`\`
   cd ~/Documents/microservices-boilerplate/dataset-v2-wt
   node eval/judge_v2/nuggets.cjs --set heldout-v3 import ~/Downloads/heldout-v3.review.edited.csv
   \`\`\`
3. Tell Claude. It will list the flagged cases, refresh \`eval/nuggets/heldout-v3.sha256.json\`, and check whether the v3 freeze must be redone.
   Freezing the nuggets (\`node eval/judge_v2/nuggets.cjs --set heldout-v3 freeze\`) is your decision and comes after the import.

The export comment column marks every change (\`edited\`, \`added\`) and flagged case (\`FLAG: ...\`); the import ignores comments.
`;

function loadReal() {
  const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
  const nug = read('eval/nuggets/heldout-v3.json');
  const refs = new Map(read('eval/nuggets/heldout-v3.references.json').map((r) => [r.id, r]));
  const rows = new Map(read('.benchmarks/dataset-v2/answer-v3/held_out.json').map((r) => [r.id, r]));
  const titles = new Map(read('eval/rag/datasets/rag-diverse-sources-v3.json').sources.map((s) => [s.youtubeId, s.title]));
  const cases = Object.keys(nug.cases).sort().map((id) => {
    const row = rows.get(id); const ref = refs.get(id); const m = row.metadata;
    const at = typeof m.referenceStartSec === 'number' ? m.referenceStartSec : null;
    const source = String(ref?.goldText ?? '').replace(/\[reel:[0-9a-f-]+:[a-z]+:\d+ ([^\]]+)\]/g, '[$1]');
    return {
      id, answerType: nug.cases[id].answerType, question: row.input.question, title: titles.get(m.youtubeId) ?? m.youtubeId,
      link: `https://www.youtube.com/watch?v=${m.youtubeId}${at === null ? '' : `&t=${Math.floor(at)}s`}`, at: at === null ? '' : clock(at),
      reference: String(row.expectedOutput.referenceAnswer ?? ''), source, nuggets: nug.cases[id].nuggets.map((n) => ({ id: n.id, text: n.text, importance: n.importance })),
    };
  });
  return { status: nug.status, cases };
}

function main() {
  const out = path.resolve(ROOT, arg('out', '.benchmarks/dataset-v2/nugget-review'));
  const data = loadReal();
  if (data.status !== 'draft') throw new Error(`the nuggets are "${data.status}", not draft: nothing left to review`);
  fs.mkdirSync(out, { recursive: true });
  const counts = { cases: data.cases.length, nuggets: data.cases.reduce((s, c) => s + c.nuggets.length, 0) };
  for (const [name, text] of [['review.html', buildPage({ cases: data.cases }, 'Review the draft nuggets (Goal 13A)')], ['GUIDE.md', GUIDE(counts)]]) {
    const f = path.join(out, name); fs.rmSync(f, { force: true }); fs.writeFileSync(f, text, { mode: 0o600 });
  }
  console.log(JSON.stringify({ ...counts, dataSha256: sha({ cases: data.cases }), pageSha256: sha(fs.readFileSync(path.join(out, 'review.html'), 'utf8')), out: path.relative(ROOT, out) }));
}

module.exports = { buildPage, embed, GUIDE };
if (require.main === module) main();
