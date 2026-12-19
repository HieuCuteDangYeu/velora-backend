/* DOM side of the nugget review page. Globals set by the page: DATA (cases), DATA_SHA, NuggetReview (nugget_review_core.js). */
(() => {
  const R = NuggetReview;
  const KEY = `velora-nugget-review-${DATA_SHA.slice(0, 16)}`;
  const $ = (id) => document.getElementById(id);
  let state = R.blank();
  try { state = JSON.parse(localStorage.getItem(KEY)) || R.blank(); } catch { state = R.blank(); }
  let cur = Math.max(0, DATA.cases.findIndex((c) => !(state.cases[c.id] && state.cases[c.id].reviewed)));
  let filter = 'all';

  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private mode: the Save progress button still works */ } };
  const toast = (msg) => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); };
  const download = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  const stateOf = (c) => state.cases[c.id];
  const matches = (c) => {
    const s = stateOf(c);
    if (filter === 'pending') return !(s && s.reviewed);
    if (filter === 'reviewed') return !!(s && s.reviewed);
    if (filter === 'flagged') return !!(s && s.flagged);
    if (filter === 'changed') return !!s && s.nuggets.some((n) => n.deleted || n.added || R.isEdited(n));
    return true;
  };
  const go = (to) => { cur = Math.min(DATA.cases.length - 1, Math.max(0, to)); render(); window.scrollTo(0, 0); };
  const step = (dir) => {
    for (let i = cur + dir; i >= 0 && i < DATA.cases.length; i += dir) if (matches(DATA.cases[i])) return go(i);
    toast(dir > 0 ? 'No more cases in this list.' : 'This is the first case in this list.');
  };

  function renderBar() {
    const s = R.summary(DATA, state);
    $('prog').textContent = `${s.reviewed} of ${s.total} reviewed`;
    $('stats').textContent = `${s.edited} edited · ${s.deleted} deleted · ${s.added} added · ${s.flagged} flagged`;
    const list = DATA.cases.map((c, i) => i).filter((i) => matches(DATA.cases[i]));
    $('pos').textContent = `Case ${cur + 1} of ${DATA.cases.length}${filter === 'all' ? '' : ` (${list.length} in this list)`}`;
    $('bar-fill').style.width = `${(100 * s.reviewed) / s.total}%`;
  }

  function nuggetRow(c, n, i) {
    const li = document.createElement('li');
    li.className = `nug${n.deleted ? ' gone' : ''}`;
    const num = document.createElement('span'); num.className = 'num'; num.textContent = String(i + 1);
    const imp = document.createElement('div'); imp.className = 'imp'; imp.setAttribute('role', 'group'); imp.setAttribute('aria-label', `Importance of key point ${i + 1}`);
    ['vital', 'okay'].forEach((v) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = v; b.className = v; b.setAttribute('aria-pressed', String(n.importance === v)); b.disabled = n.deleted;
      b.onclick = () => { R.setImportance(DATA, state, c.id, i, v); persist(); render(true); };
      imp.append(b);
    });
    const ta = document.createElement('textarea'); ta.value = n.text; ta.rows = 2; ta.readOnly = n.deleted; ta.setAttribute('aria-label', `Key point ${i + 1}`);
    const fit = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
    ta.oninput = () => { R.setText(DATA, state, c.id, i, ta.value); persist(); fit(); renderBar(); tag.textContent = tagText(c, i); };
    ta.onkeydown = (e) => { if (e.key === 'Escape') ta.blur(); };
    const tag = document.createElement('span'); tag.className = 'tag';
    const tagText = (cc, k) => { const x = R.view(DATA, state, cc.id).nuggets[k]; return x.deleted ? 'deleted' : x.added ? 'added' : R.isEdited(x) ? 'edited' : ''; };
    tag.textContent = tagText(c, i);
    const del = document.createElement('button'); del.type = 'button'; del.className = 'del'; del.textContent = n.deleted ? 'Restore' : (n.added ? 'Remove' : 'Delete');
    del.onclick = () => { R.toggleDelete(DATA, state, c.id, i); persist(); render(true); };
    li.append(num, imp, ta, tag, del);
    requestAnimationFrame(fit);
    return li;
  }

  function render(keepScroll) {
    const c = DATA.cases[cur];
    const s = R.view(DATA, state, c.id);
    renderBar();
    $('type').textContent = c.answerType.replace(/_/g, ' ').toLowerCase();
    $('video').textContent = c.title;
    const a = $('moment'); a.href = c.link; a.textContent = c.at ? `Open the video at ${c.at}` : 'Open the video';
    $('q').textContent = c.question;
    $('ref').textContent = c.reference;
    $('src').textContent = c.source || '(no source text stored for this case)';
    $('hint').textContent = c.answerType === 'SCENE_DESCRIPTION' || c.answerType === 'MULTIMODAL_FACTS'
      ? 'This case is about what is on screen: open the video and look at the frames, the source text is a machine description.' : '';
    const ol = $('nuggets'); ol.replaceChildren(...s.nuggets.map((n, i) => nuggetRow(c, n, i)));
    $('flag').checked = s.flagged; $('note').value = s.note || '';
    $('reviewed').textContent = s.reviewed ? 'Approved' : 'Not approved yet';
    $('reviewed').className = `pill${s.reviewed ? ' ok' : ''}`;
    $('approve').textContent = s.reviewed ? 'Approved. Go to next (A)' : 'Approve and go to next (A)';
    document.querySelectorAll('[data-nav]').forEach((b) => { b.disabled = false; });
    if (!keepScroll) window.scrollTo(0, 0);
  }

  const approve = () => { R.setReviewed(DATA, state, DATA.cases[cur].id, true); persist(); renderBar(); step(1); };
  $('approve').onclick = approve;
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('add').onclick = () => { const i = R.addNugget(DATA, state, DATA.cases[cur].id); persist(); render(true); const t = $('nuggets').querySelectorAll('textarea')[i]; if (t) t.focus(); };
  $('flag').onchange = (e) => { R.setFlag(DATA, state, DATA.cases[cur].id, e.target.checked, undefined); persist(); renderBar(); if (e.target.checked) $('note').focus(); };
  $('note').oninput = (e) => { R.setFlag(DATA, state, DATA.cases[cur].id, R.view(DATA, state, DATA.cases[cur].id).flagged, e.target.value); persist(); };
  $('filter').onchange = (e) => { filter = e.target.value; if (!matches(DATA.cases[cur])) step(1); else render(true); };
  $('jump').onchange = (e) => { const n = Number(e.target.value); if (n >= 1 && n <= DATA.cases.length) go(n - 1); e.target.value = ''; };
  $('help').onclick = () => { const p = $('help-panel'); const open = p.hidden; p.hidden = !open; $('help').setAttribute('aria-expanded', String(open)); try { localStorage.setItem('velora-nugget-help-seen', '1'); } catch { /* ignore */ } };

  // Copy to the clipboard. navigator.clipboard needs a secure page; the fallback (a hidden text box and execCommand) works from a file.
  const copyText = async (text, what) => {
    try { await navigator.clipboard.writeText(text); toast(`Copied: ${what}.`); return; } catch { /* fall back below */ }
    const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    t.remove();
    if (ok) toast(`Copied: ${what}.`); else prompt('Copy this text (Ctrl+C), the browser blocked the clipboard:', text);
  };
  const copyCase = (full) => copyText(R.caseText(DATA, state, DATA.cases[cur].id, { full }), full ? 'the full case (question, reference answer, key points, source text)' : 'the question and the key points');
  $('copy').onclick = () => copyCase(false);
  $('copy-full').onclick = () => copyCase(true);

  $('export').onclick = () => {
    const problems = R.validate(DATA, state);
    const box = $('problems');
    if (problems.length) { box.hidden = false; box.innerHTML = ''; const h = document.createElement('strong'); h.textContent = 'Fix these before exporting (the import would refuse the file):'; const ul = document.createElement('ul'); problems.forEach((p) => { const li = document.createElement('li'); li.textContent = p; ul.append(li); }); box.append(h, ul); box.scrollIntoView(); return; }
    box.hidden = true;
    const s = R.summary(DATA, state);
    if (s.remaining > 0 && !confirm(`${s.remaining} case(s) are not approved yet. They will be exported exactly as extracted. Export anyway?`)) return;
    download('heldout-v3.review.edited.csv', R.exportCsv(DATA, state), 'text/csv');
    toast(`Exported ${s.total} cases. Next: run the import command from the guide.`);
  };
  $('save').onclick = () => { download('nugget-review-progress.json', R.saveProgress(DATA_SHA, state), 'application/json'); toast('Progress file saved (the page also saves in this browser by itself).'); };
  $('load').onchange = (e) => { const f = e.target.files[0]; if (!f) return; f.text().then((t) => { try { state = R.loadProgress(DATA_SHA, t); persist(); render(); toast('Progress loaded.'); } catch (err) { alert(err.message); } }); e.target.value = ''; };

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT');
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); approve(); return; }
    if (typing || e.altKey || e.ctrlKey || e.metaKey) return;
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (digit) {
      const i = Number(digit[1]) - 1; const c = DATA.cases[cur]; const ns = R.view(DATA, state, c.id).nuggets;
      if (i >= ns.length) return;
      e.preventDefault();
      if (e.shiftKey) { R.setImportance(DATA, state, c.id, i, ns[i].importance === 'vital' ? 'okay' : 'vital'); } else R.toggleDelete(DATA, state, c.id, i);
      persist(); render(true); return;
    }
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'enter') { e.preventDefault(); approve(); }
    else if (k === 'n' || k === 'arrowright') { e.preventDefault(); step(1); }
    else if (k === 'p' || k === 'arrowleft') { e.preventDefault(); step(-1); }
    else if (k === '+' || k === '=') { e.preventDefault(); $('add').click(); }
    else if (k === 'f') { e.preventDefault(); $('flag').checked = !$('flag').checked; $('flag').onchange({ target: $('flag') }); }
    else if (k === 'c') { e.preventDefault(); copyCase(e.shiftKey); }
    else if (k === 's') { const d = $('srcd'); d.open = !d.open; }
    else if (k === '?') { $('help').click(); }
  });

  let seen = false; try { seen = localStorage.getItem('velora-nugget-help-seen') === '1'; } catch { /* ignore */ }
  if (!seen) $('help').click();
  render();
})();
