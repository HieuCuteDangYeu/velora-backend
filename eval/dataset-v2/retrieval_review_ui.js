/* Browser script of the retrieval review page (Goal 13A). Plain DOM, no dependencies. Held-out text arrives in DATA (embedded by retrieval_review_page.cjs)
 * and is only ever written with textContent. The pure functions at the top are also loaded by the unit test through `module.exports`. */
'use strict';
const VERDICTS = ['correct', 'fixable', 'wrong'];
const REASONS = [
  ['short', 'range too short'], ['long', 'range too long'], ['shifted', 'range is in the wrong place'], ['absent', 'the answer is not in the range'],
  ['vague', 'question vague or has several answers'], ['other', 'question is about something else'], ['asr', 'caption errors hide the answer'],
];

function emptyLabel() { return { verdict: null, reasons: [], note: '' }; }
function summary(items, labels) {
  const out = { total: items.length, marked: 0, correct: 0, fixable: 0, wrong: 0 };
  for (const it of items) { const v = (labels[it.itemId] || {}).verdict; if (v) { out.marked += 1; out[v] += 1; } }
  return out;
}
function exportDoc(items, labels, packetSha256, now = new Date()) {
  return {
    format: 'velora-spot-check-v1', packetSha256, exportedAt: now.toISOString(),
    items: items.map((it) => { const l = labels[it.itemId] || emptyLabel(); return { itemId: it.itemId, kind: 'retrieval', verdict: l.verdict || null, reasons: l.reasons || [], note: l.note || '' }; }),
  };
}
function importLabels(doc, items, packetSha256) {
  if (!doc || doc.format !== 'velora-spot-check-v1') throw new Error('this is not a spot-check labels file');
  if (doc.packetSha256 !== packetSha256) throw new Error('this file comes from a different packet');
  const known = new Set(items.map((i) => i.itemId)); const labels = {};
  for (const x of doc.items || []) {
    if (!known.has(x.itemId)) continue;
    if (x.verdict && !VERDICTS.includes(x.verdict)) throw new Error(`bad verdict ${x.verdict}`);
    if (x.verdict || x.note || (x.reasons || []).length) labels[x.itemId] = { verdict: x.verdict || null, reasons: x.reasons || [], note: x.note || '' };
  }
  return labels;
}
function caseText(it, label) {
  return [`Question:\n${it.question}`, `Marked range: ${it.range} of "${it.title}"`, `Draft answer (AI reviewer):\n${it.draftAnswer}`, `Text of the marked range:\n${it.reference}`,
    label && label.verdict ? `My mark: ${label.verdict}${label.note ? ` (${label.note})` : ''}` : ''].filter(Boolean).join('\n\n');
}
if (typeof module !== 'undefined' && module.exports) { module.exports = { VERDICTS, REASONS, emptyLabel, summary, exportDoc, importLabels, caseText }; }

if (typeof document !== 'undefined' && typeof DATA !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const items = DATA.items; const KEY = `velora-retrieval-review-${DATA_SHA.slice(0, 16)}`;
  let labels = {}; let cur = 0; let filter = 'all'; let showDraft = true; let showRef = true;
  try { labels = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { labels = {}; }
  const lab = (i) => (labels[items[i].itemId] ||= emptyLabel());
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(labels)); } catch (e) { toast('Could not save in this browser: use Save progress'); } };
  let toastTimer = 0;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2200); }
  const visible = (i) => {
    const v = (labels[items[i].itemId] || {}).verdict;
    return filter === 'all' || (filter === 'unmarked' && !v) || (filter === 'marked' && v) || (filter === 'problems' && (v === 'fixable' || v === 'wrong'));
  };
  function go(i) { cur = Math.max(0, Math.min(items.length - 1, i)); render(); window.scrollTo(0, 0); }
  function step(dir) { for (let i = cur + dir; i >= 0 && i < items.length; i += dir) if (visible(i)) return go(i); toast(dir > 0 ? 'No more cards in this view' : 'This is the first card in this view'); }
  function nextUnmarked(from) { for (let k = 1; k <= items.length; k += 1) { const i = (from + k) % items.length; if (!(labels[items[i].itemId] || {}).verdict) return i; } return -1; }
  function mark(v) {
    const l = lab(cur); l.verdict = l.verdict === v ? null : v; if (v === 'correct') l.reasons = []; save();
    if (!l.verdict) return render();
    const n = nextUnmarked(cur);
    if (v === 'correct' && n >= 0) go(n); else if (v === 'correct') { render(); toast('All cards are marked: press Export'); } else render();
  }
  function render() {
    const it = items[cur]; const l = lab(cur); const s = summary(items, labels);
    $('prog').textContent = `${s.marked} of ${s.total} marked`; $('stats').textContent = `${s.correct} correct · ${s.fixable} fixable · ${s.wrong} wrong`;
    $('pos').textContent = `card ${cur + 1} of ${s.total}`; $('bar-fill').style.width = `${(100 * s.marked) / s.total}%`;
    $('type').textContent = `${it.type} · ${it.tier}`; $('video').textContent = it.title; $('lang').textContent = `question ${it.questionLanguage} · audio ${it.audioLanguage}${it.crossLingual ? ' (cross-language)' : ''}`;
    $('strat').textContent = `${it.genre} · ${it.audioCondition} · ${it.durationBand}`;
    $('moment').href = it.link; $('moment').textContent = `Open the video at ${it.range.split(' to ')[0]}`; $('range').textContent = it.range;
    $('q').textContent = it.question; $('draft').textContent = it.draftAnswer; $('ref').textContent = it.reference;
    $('draftbox').hidden = !showDraft; $('refbox').hidden = !showRef; $('tdraft').setAttribute('aria-pressed', String(showDraft)); $('tref').setAttribute('aria-pressed', String(showRef));
    document.querySelectorAll('#verdicts button').forEach((b) => b.setAttribute('aria-pressed', String(l.verdict === b.dataset.v)));
    $('reasonbox').hidden = !(l.verdict === 'fixable' || l.verdict === 'wrong');
    document.querySelectorAll('#reasons button').forEach((b) => b.setAttribute('aria-pressed', String(l.reasons.includes(b.dataset.r))));
    if (document.activeElement !== $('note')) $('note').value = l.note;
    $('state').textContent = l.verdict ? `Marked ${l.verdict}` : 'Not marked yet';
    $('state').className = `pill ${l.verdict || ''}`;
  }
  // build the static controls
  VERDICTS.forEach((v, i) => { const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.textContent = `${i + 1}  ${v}`; b.className = `v-${v}`; b.onclick = () => mark(v); $('verdicts').appendChild(b); });
  REASONS.forEach(([r, text]) => { const b = document.createElement('button'); b.type = 'button'; b.dataset.r = r; b.textContent = text; b.onclick = () => { const l = lab(cur); l.reasons = l.reasons.includes(r) ? l.reasons.filter((x) => x !== r) : [...l.reasons, r]; save(); render(); }; $('reasons').appendChild(b); });
  $('note').oninput = (e) => { lab(cur).note = e.target.value; save(); };
  $('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
  $('unmarked').onclick = () => { const n = nextUnmarked(cur); if (n < 0) toast('Every card is marked'); else go(n); };
  $('filter').onchange = (e) => { filter = e.target.value; if (!visible(cur)) { const n = items.findIndex((_, i) => visible(i)); if (n >= 0) go(n); else toast('No cards in this view'); } render(); };
  $('jump').onchange = (e) => { const n = Number(e.target.value); if (n >= 1 && n <= items.length) go(n - 1); };
  $('tdraft').onclick = () => { showDraft = !showDraft; render(); }; $('tref').onclick = () => { showRef = !showRef; render(); };
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch (e) {
      const t = document.createElement('textarea'); t.readOnly = true; t.value = text; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); toast(ok ? 'Copied' : 'Copy was blocked by the browser');
    }
  }
  $('copy').onclick = () => copyText(caseText(items[cur], lab(cur)));
  function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); }
  $('save').onclick = () => { download('retrieval-review-progress.json', JSON.stringify(exportDoc(items, labels, DATA_SHA), null, 2)); toast('Progress file saved'); };
  $('export').onclick = () => {
    const s = summary(items, labels);
    if (s.marked < s.total && !window.confirm(`${s.total - s.marked} cards are not marked yet. Export anyway?`)) return;
    download('spot-check-labels.json', JSON.stringify(exportDoc(items, labels, DATA_SHA), null, 2)); toast(`Exported ${s.marked} marks`);
  };
  $('load').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { labels = importLabels(JSON.parse(await f.text()), items, DATA_SHA); save(); render(); toast('Progress loaded'); } catch (err) { window.alert(err.message); }
    e.target.value = '';
  };
  $('help').onclick = () => { const p = $('help-panel'); p.hidden = !p.hidden; $('help').setAttribute('aria-expanded', String(!p.hidden)); };
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === '1' || k === '2' || k === '3') mark(VERDICTS[Number(k) - 1]);
    else if (k === 'n' || k === 'arrowright') step(1); else if (k === 'p' || k === 'arrowleft') step(-1); else if (k === 'u') $('unmarked').click();
    else if (k === 'd') $('tdraft').click(); else if (k === 'r') $('tref').click(); else if (k === 'c') $('copy').click(); else if (k === '?') $('help').click();
    else if (k === 'o') window.open($('moment').href, '_blank', 'noopener'); else return;
    e.preventDefault();
  });
  if (!Object.keys(labels).length) { $('help-panel').hidden = false; $('help').setAttribute('aria-expanded', 'true'); }
  const first = items.findIndex((it) => !(labels[it.itemId] || {}).verdict); cur = first >= 0 ? first : 0; render();
}
