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

// ---------------------------------------------------------------- judge-free citation metrics (judge-v2.4)
// A range is { reelId, startSec, endSec }. The overlap rule is the "lenient hit" of eval/retrieval_ablation/ablation.py.
const MIN_OVERLAP_SEC = 5;
const MIN_GOLD_SHARE = 0.3;
const isPoint = (r) => !(r.endSec > r.startSec);
const overlapSec = (a, b) => Math.max(0, Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec));

/**
 * Same reel and overlap >= min(5 s, 30% of the gold length). A single-time gold or citation (a video frame) has no
 * length, so the rule can never fire on it; there, lying inside the other range (ends included) counts.
 */
function goldHit(cited, gold) {
  if (cited.reelId !== gold.reelId) return false;
  if (isPoint(cited) || isPoint(gold)) return cited.startSec <= gold.endSec && gold.startSec <= cited.endSec;
  const overlap = overlapSec(cited, gold);
  return overlap > 0 && overlap >= Math.min(MIN_OVERLAP_SEC, MIN_GOLD_SHARE * (gold.endSec - gold.startSec));
}

function intervalIou(cited, gold) {
  if (cited.reelId !== gold.reelId) return 0;
  const inter = overlapSec(cited, gold);
  const union = Math.max(0, cited.endSec - cited.startSec) + Math.max(0, gold.endSec - gold.startSec) - inter;
  return union > 0 ? inter / union : 0;
}

const timedRange = (c) => {
  if (c.startTime === null || c.startTime === undefined || c.startTime === '') return null;
  const startSec = Number(c.startTime);
  const endSec = Number(c.endTime ?? c.startTime);
  return Number.isFinite(startSec) && Number.isFinite(endSec) ? { reelId: c.reelId, startSec, endSec } : null;
};

/**
 * goldOverlapShare: cited time ranges that hit any gold interval / cited time ranges (null without either).
 * bestGoldIou: for each gold interval with a length, the IoU of the best-matching citation (0 with no citation), then
 * the mean. Single-time gold has no IoU and is only counted (pointGoldIntervals).
 */
function goldCitationMetrics(citations, gold) {
  const timed = citations.map(timedRange).filter(Boolean);
  const spans = gold.filter((g) => !isPoint(g));
  return {
    citations: citations.length, timedCitations: timed.length, goldIntervals: gold.length, pointGoldIntervals: gold.length - spans.length,
    goldOverlapShare: timed.length && gold.length ? timed.filter((c) => gold.some((g) => goldHit(c, g))).length / timed.length : null,
    bestGoldIou: spans.length ? mean(spans.map((g) => Math.max(0, ...timed.map((c) => intervalIou(c, g))))) : null,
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

module.exports = { goldHit, intervalIou, goldCitationMetrics, faithfulnessMetrics, nuggetRecall, isBorderline, majorityPass, combinePairwise, pairwiseSummary, sampleSd, meanAbsPairDiff, mean };
