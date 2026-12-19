/* Pure logic of the nugget review page (no DOM), shared by the page and its tests.
 *
 * data  = { id, cases: [{ id, answerType, question, nuggets: [{ id, text, importance }], ... }] }  (what the page embeds)
 * state = { cases: { [caseId]: { reviewed, flagged, note, nuggets: [{ id, text, importance, origText, origImportance, deleted, added }] } } }
 *         a case that was never touched has no entry and is exported exactly as extracted.
 *
 * exportCsv() writes the file `node eval/judge_v2/nuggets.cjs --set heldout-v3 import <csv>` reads: same header, action keep|delete,
 * importance vital|okay, at least one kept nugget per case.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NuggetReview = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const HEADER = ['case_id', 'answer_type', 'question', 'nugget_id', 'importance', 'nugget', 'action', 'comment'];
  const IMPORTANCE = ['vital', 'okay'];
  const cell = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;

  const blank = () => ({ version: 1, cases: {} });

  /** The editable copy of one case, created on first touch. */
  function touch(data, state, id) {
    if (!state.cases[id]) {
      const c = data.cases.find((x) => x.id === id);
      if (!c) throw new Error(`unknown case ${id}`);
      state.cases[id] = {
        reviewed: false, flagged: false, note: '',
        nuggets: c.nuggets.map((n) => ({ id: n.id, text: n.text, importance: n.importance, origText: n.text, origImportance: n.importance, deleted: false, added: false })),
      };
    }
    return state.cases[id];
  }

  /** What the case looks like now (the untouched extraction when there is no entry). */
  function view(data, state, id) {
    return state.cases[id] ?? {
      reviewed: false, flagged: false, note: '',
      nuggets: data.cases.find((x) => x.id === id).nuggets.map((n) => ({ id: n.id, text: n.text, importance: n.importance, origText: n.text, origImportance: n.importance, deleted: false, added: false })),
    };
  }

  const isEdited = (n) => !n.added && (n.text !== n.origText || n.importance !== n.origImportance);

  function setText(data, state, id, index, text) { touch(data, state, id).nuggets[index].text = text; }
  function setImportance(data, state, id, index, importance) {
    if (!IMPORTANCE.includes(importance)) throw new Error(`importance must be vital or okay, got ${importance}`);
    touch(data, state, id).nuggets[index].importance = importance;
  }
  function toggleDelete(data, state, id, index) {
    const c = touch(data, state, id);
    if (c.nuggets[index].added) c.nuggets.splice(index, 1); // a nugget you added is simply removed
    else c.nuggets[index].deleted = !c.nuggets[index].deleted;
  }
  function addNugget(data, state, id, importance = 'okay') {
    const c = touch(data, state, id);
    const used = new Set(c.nuggets.map((n) => n.id));
    let k = 1; while (used.has(`a${k}`)) k += 1;
    c.nuggets.push({ id: `a${k}`, text: '', importance, origText: '', origImportance: importance, deleted: false, added: true });
    return c.nuggets.length - 1;
  }
  function setReviewed(data, state, id, value = true) { touch(data, state, id).reviewed = value; }
  function setFlag(data, state, id, flagged, note) {
    const c = touch(data, state, id);
    c.flagged = flagged;
    if (note !== undefined) c.note = note;
  }

  function summary(data, state) {
    const out = { total: data.cases.length, reviewed: 0, flagged: 0, edited: 0, deleted: 0, added: 0, remaining: 0 };
    for (const c of data.cases) {
      const s = state.cases[c.id];
      if (!s) continue;
      if (s.reviewed) out.reviewed += 1;
      if (s.flagged) out.flagged += 1;
      for (const n of s.nuggets) { if (n.deleted) out.deleted += 1; else if (n.added) out.added += 1; else if (isEdited(n)) out.edited += 1; }
    }
    out.remaining = out.total - out.reviewed;
    return out;
  }

  /** Reasons the import would refuse the file, one string per problem; empty = ready to export. */
  function validate(data, state) {
    const problems = [];
    data.cases.forEach((c, i) => {
      const s = state.cases[c.id];
      if (!s) return;
      const kept = s.nuggets.filter((n) => !n.deleted);
      if (!kept.length) problems.push(`case ${i + 1}: every nugget is deleted (keep at least one, and flag the case if the reference itself is wrong)`);
      kept.forEach((n) => { if (!n.text.trim()) problems.push(`case ${i + 1}: an empty nugget (type the fact or delete the line)`); });
    });
    return problems;
  }

  function exportCsv(data, state) {
    const rows = [HEADER.map(cell).join(',')];
    for (const c of data.cases) {
      const s = view(data, state, c.id);
      let first = true;
      for (const n of s.nuggets) {
        let comment = n.added ? 'added' : isEdited(n) ? 'edited' : '';
        if (first && s.flagged) comment = `FLAG${s.note ? `: ${s.note}` : ''}${comment ? ` | ${comment}` : ''}`;
        else if (first && s.note) comment = `${s.note}${comment ? ` | ${comment}` : ''}`;
        rows.push([c.id, c.answerType, c.question, n.id, n.importance, n.text, n.deleted ? 'delete' : 'keep', comment].map(cell).join(','));
        first = false;
      }
    }
    return `${rows.join('\n')}\n`;
  }

  /** Plain text of one case for pasting elsewhere (to ask someone, or a model): the question and the key points as they are now;
   *  full = also the video link, the reference answer and the source text. A key point marked for deletion is shown as such. */
  function caseText(data, state, id, { full = false } = {}) {
    const i = data.cases.findIndex((x) => x.id === id);
    const c = data.cases[i]; const s = view(data, state, id);
    const lines = [];
    if (full) {
      lines.push(`Case ${i + 1} of ${data.cases.length} (${String(c.answerType).replace(/_/g, ' ').toLowerCase()})`);
      if (c.title) lines.push(`Video: ${c.title}`);
      if (c.link) lines.push(`Link${c.at ? ` (moment ${c.at})` : ''}: ${c.link}`);
      lines.push('');
    }
    lines.push('Question:', c.question, '');
    if (full) lines.push('Reference answer:', c.reference ?? '', '');
    lines.push('Key points:');
    s.nuggets.forEach((n, k) => lines.push(`${k + 1}. [${n.importance}] ${n.text}${n.deleted ? '  (marked for deletion)' : ''}`));
    if (s.flagged) lines.push('', `Flagged: the question or reference may be wrong${s.note ? ` (${s.note})` : ''}`);
    if (full && c.source) lines.push('', 'Source text the reference was written from:', c.source);
    return `${lines.join('\n')}\n`;
  }

  /** Progress file: only what the reviewer changed, tied to the data it was made on. */
  const saveProgress = (dataSha, state) => JSON.stringify({ format: 'velora-nugget-review-v1', dataSha, savedAt: new Date().toISOString(), state }, null, 1);
  function loadProgress(dataSha, text) {
    const d = JSON.parse(text);
    if (d.format !== 'velora-nugget-review-v1') throw new Error('this is not a nugget review progress file');
    if (d.dataSha !== dataSha) throw new Error('this progress file was made on a different page (the data changed)');
    return d.state;
  }

  return { HEADER, blank, touch, view, isEdited, setText, setImportance, toggleDelete, addNugget, setReviewed, setFlag, summary, validate, exportCsv, caseText, saveProgress, loadProgress };
}));
