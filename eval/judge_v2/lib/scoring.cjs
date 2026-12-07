'use strict';
/** Pure scoring for Judge v2. No model calls here. */

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/**
 * claims: [{ verdict: 'supported'|'not_supported', supporting_citations: number[] (1-based) }]
 * Faithfulness = supported / claims. Citation recall = claims with a supporting citation / claims.
 * Citation precision = citations that support at least one claim / citations.
 * Returns null metrics (not 0) when there is nothing to measure, so an answer without claims is not scored.
 */
function faithfulnessMetrics(claims, citationCount) {
  const n = claims.length;
  const valid = (c) => (c.supporting_citations ?? []).filter((i) => Number.isInteger(i) && i >= 1 && i <= citationCount);
  const supported = claims.filter((c) => c.verdict === 'supported').length;
  const withCitation = claims.filter((c) => valid(c).length > 0).length;
  const used = new Set(claims.flatMap(valid));
  return {
    claims: n,
    supported,
    faithfulness: n ? supported / n : null,
    citationRecall: n ? withCitation / n : null,
    citationPrecision: n && citationCount ? used.size / citationCount : null,
    // the verdict and the cited-support list disagree for this many claims (judge inconsistency)
    inconsistent: claims.filter((c) => (c.verdict === 'supported') !== (valid(c).length > 0)).length,
  };
}

/**
 * Nugget recall, vital-weighted. nuggets: [{id, importance}], verdicts: [{id, verdict}].
 * A missing verdict is an error: a nugget that was never judged must not count as absent.
 */
function nuggetRecall(nuggets, verdicts, { credit, weight }) {
  const byId = new Map(verdicts.map((v) => [v.id, v.verdict]));
  let got = 0;
  let total = 0;
  let vitalGot = 0;
  let vitalTotal = 0;
  const counts = { present: 0, partial: 0, absent: 0 };
  for (const n of nuggets) {
    const verdict = byId.get(n.id);
    if (!(verdict in credit)) throw new Error(`no valid verdict for nugget ${n.id}`);
    const w = weight[n.importance];
    if (w === undefined) throw new Error(`nugget ${n.id} has no importance`);
    got += w * credit[verdict];
    total += w;
    counts[verdict] += 1;
    if (n.importance === 'vital') { vitalGot += credit[verdict]; vitalTotal += 1; }
  }
  return { recall: total ? got / total : null, vitalRecall: vitalTotal ? vitalGot / vitalTotal : null, nuggets: nuggets.length, ...counts };
}

const isBorderline = (score, { passThreshold, borderlineBand }) =>
  typeof score === 'number' && Math.abs(score - passThreshold) <= borderlineBand + 1e-12;

function majorityPass(samples, passThreshold) {
  const passes = samples.filter((s) => s >= passThreshold).length;
  return passes * 2 > samples.length;
}

/** `first` was asked with (A, B) as (1, 2); `swapped` with (B, A) as (1, 2). Only agreement counts. */
function combinePairwise(first, swapped) {
  const a = first === '1' ? 'A' : first === '2' ? 'B' : first === 'tie' ? 'tie' : undefined;
  const b = swapped === '1' ? 'B' : swapped === '2' ? 'A' : swapped === 'tie' ? 'tie' : undefined;
  if (!a || !b) throw new Error('pairwise verdicts must be 1, 2 or tie');
  return a === b ? { verdict: a, consistent: true } : { verdict: 'inconsistent', consistent: false };
}

function pairwiseSummary(results) {
  const c = { A: 0, B: 0, tie: 0, inconsistent: 0 };
  for (const r of results) c[r.verdict] += 1;
  const n = results.length;
  return { n, ...c, consistentRate: n ? (n - c.inconsistent) / n : null, decided: c.A + c.B };
}

/** Sample SD (n - 1). */
function sampleSd(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** Mean absolute difference over all pairs of samples of one item. */
function meanAbsPairDiff(xs) {
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < xs.length; i += 1) for (let j = i + 1; j < xs.length; j += 1) { sum += Math.abs(xs[i] - xs[j]); pairs += 1; }
  return pairs ? sum / pairs : 0;
}

module.exports = { faithfulnessMetrics, nuggetRecall, isBorderline, majorityPass, combinePairwise, pairwiseSummary, sampleSd, meanAbsPairDiff, mean };
