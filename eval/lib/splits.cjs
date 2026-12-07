'use strict';
/**
 * Split guards for paper experiments.
 *
 * Rule 6: nothing is tuned on the 160 held-out answer cases or on held-out
 * videos, and retrieval data is split by video, not by question. Existing
 * datasets already carry a `split` field (`dev|heldout` for rag-diverse-v1,
 * `development|held_out` for the 400-case answer set); this module only
 * normalises those labels and refuses to hand out held-out rows by accident.
 */

const ALIASES = { dev: 'dev', development: 'dev', train: 'dev', heldout: 'heldout', held_out: 'heldout', 'held-out': 'heldout', test: 'heldout' };

function normalizeSplit(label) {
  const s = ALIASES[String(label || '').toLowerCase()];
  if (!s) throw new Error(`unknown split label ${JSON.stringify(label)}`);
  return s;
}

/**
 * Fails when one video has rows in both splits (a question-level split would
 * leak the video). Rows without a split label are an error too.
 */
function assertVideoLevelSplit(rows, { videoOf = (r) => r.fixtureId, splitOf = (r) => r.split } = {}) {
  const seen = new Map();
  const leaks = new Set();
  for (const r of rows) {
    const v = videoOf(r);
    if (v === undefined || v === null) throw new Error(`row ${r.id} has no video id`);
    const s = normalizeSplit(splitOf(r));
    if (seen.has(v) && seen.get(v) !== s) leaks.add(v);
    seen.set(v, s);
  }
  if (leaks.size) throw new Error(`video(s) in both splits: ${[...leaks].join(', ')}`);
  const videos = { dev: 0, heldout: 0 };
  for (const s of seen.values()) videos[s] += 1;
  return { videos };
}

/**
 * Rows for the requested split. `heldout` needs `allowHeldout: true`, which
 * a run script should set only for the final, frozen-config evaluation.
 */
function selectSplit(rows, split, { allowHeldout = false, splitOf = (r) => r.split } = {}) {
  if (split === 'all') {
    if (!allowHeldout) throw new Error('split "all" includes held-out rows; pass allowHeldout (final evaluation only)');
    return rows.slice();
  }
  const want = normalizeSplit(split);
  if (want === 'heldout' && !allowHeldout) {
    throw new Error('refusing to read held-out rows: pass --final-heldout only for the final run with a frozen configuration');
  }
  return rows.filter((r) => normalizeSplit(splitOf(r)) === want);
}

module.exports = { normalizeSplit, assertVideoLevelSplit, selectSplit };
