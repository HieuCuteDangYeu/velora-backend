#!/usr/bin/env node
'use strict';
/**
 * Does the judge-v2.4 citation metric notice a wrong citation? No model is called.
 * On 20 of the 100 dev answers, one citation is moved to another time range of the same reel and evidence type that does
 * not touch the original (seeded). "Caught" = the share of cited ranges that overlap gold went down. The replacement is
 * chosen without looking at gold, so it can still land on gold and go unnoticed.
 *   node eval/judge_v2/citation_probe.cjs [--limit 20]
 * Also reports the metric on all 100 answers of both saved builds, and the chance level: how often a range drawn at
 * random from the case's evidence hits gold.
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const D = require('./lib/data.cjs');
const S = require('./lib/scoring.cjs');

const SEED = 20261207;
const key = (...parts) => harness.sha256([SEED, ...parts].join(':'));
const pick = (xs, ...salt) => [...xs].sort((a, b) => key(...salt, JSON.stringify(a)).localeCompare(key(...salt, JSON.stringify(b))))[0];

/** Every (citation index, replacement range) where the replacement does not touch the original range. */
function possibleMoves(fixture, citations) {
  return citations.flatMap((c, index) => {
    if (c.startTime === null || c.startTime === undefined) return [];
    const start = Number(c.startTime);
    const end = Number(c.endTime ?? c.startTime);
    const pool = c.evidenceType === 'VISUAL' ? fixture.scenes ?? [] : fixture.chunks ?? [];
    return pool.filter((e) => e.reelId === c.reelId && (Number(e.endTime ?? e.startTime) < start || Number(e.startTime) > end))
      .map((e) => ({ index, startTime: Number(e.startTime), endTime: Number(e.endTime ?? e.startTime) }));
  });
}

/** One seeded move: first which citation, then where it goes. Null when the reel offers no other range. */
function moveCitation(fixture, citations, salt) {
  const moves = possibleMoves(fixture, citations);
  if (!moves.length) return null;
  const index = pick([...new Set(moves.map((m) => m.index))], salt, 'citation');
  const to = pick(moves.filter((m) => m.index === index), salt, 'range');
  return { index, to, citations: citations.map((c, i) => (i === index ? { ...c, startTime: to.startTime, endTime: to.endTime } : c)) };
}

const asRange = (e) => ({ reelId: e.reelId, startSec: Number(e.startTime), endSec: Number(e.endTime ?? e.startTime) });
function chanceHitRate(c) {
  const gold = D.goldIntervals(c.fixture, c.relevantEvidenceIds);
  const all = [...(c.fixture.chunks ?? []), ...(c.fixture.scenes ?? [])];
  return S.mean(all.map((e) => (gold.some((g) => S.goldHit(asRange(e), g)) ? 1 : 0)));
}

const avg = (xs) => { const v = xs.filter((x) => typeof x === 'number'); return { cases: v.length, mean: v.length ? S.mean(v) : null }; };

function main(argv) {
  const limit = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : 20;
  const cases = D.selectCases(D.loadDevCases()).selected;
  const saved = D.loadResponses();
  const metricsOf = (c, citations) => S.goldCitationMetrics(citations, D.goldIntervals(c.fixture, c.relevantEvidenceIds));
  const baseline = D.loadResponses(path.join(D.DEFAULT_RESPONSES, '..', '..', 'cohort-v8-baseline', 'responses.jsonl'));
  const describe = (responses) => {
    const all = cases.map((c) => metricsOf(c, responses.get(c.id).citations));
    return { cases: cases.length, answersWithoutCitation: all.filter((m) => !m.citations).length,
      goldOverlapShare: { ...avg(all.map((m) => m.goldOverlapShare)), casesBelow1: all.filter((m) => m.goldOverlapShare !== null && m.goldOverlapShare < 1).length },
      bestGoldIou: avg(all.map((m) => m.bestGoldIou)) };
  };
  const eligible = cases.filter((c) => possibleMoves(c.fixture, saved.get(c.id).citations).length);
  const chosen = [...eligible].sort((a, b) => key(a.id).localeCompare(key(b.id))).slice(0, limit);
  const rows = chosen.map((c) => {
    const citations = saved.get(c.id).citations;
    const moved = moveCitation(c.fixture, citations, c.id);
    const before = metricsOf(c, citations);
    const after = metricsOf(c, moved.citations);
    return { caseId: c.id, answerType: c.answerType, citation: moved.index + 1, movedTo: [moved.to.startTime, moved.to.endTime],
      shareBefore: before.goldOverlapShare, shareAfter: after.goldOverlapShare, iouBefore: before.bestGoldIou, iouAfter: after.bestGoldIou,
      caught: after.goldOverlapShare < before.goldOverlapShare };
  });
  const dropped = (r) => r.iouBefore !== null && r.iouAfter < r.iouBefore - 1e-12;
  const summary = {
    probe: { answers: rows.length, eligible: eligible.length, caughtByOverlapShare: rows.filter((r) => r.caught).length,
      couldNotDrop: rows.filter((r) => r.shareBefore === 0).length,
      withIou: rows.filter((r) => r.iouBefore !== null).length, iouDropped: rows.filter(dropped).length,
      caughtByEither: rows.filter((r) => r.caught || dropped(r)).length },
    candidate: describe(saved),
    baseline: describe(baseline),
    chanceARandomRangeHitsGold: S.mean(cases.map(chanceHitRate)),
    goldIntervals: cases.reduce((n, c) => n + D.goldIntervals(c.fixture, c.relevantEvidenceIds).length, 0),
    pointGoldIntervals: cases.reduce((n, c) => n + D.goldIntervals(c.fixture, c.relevantEvidenceIds).filter((g) => !(g.endSec > g.startSec)).length, 0),
  };
  const fp = D.datasetFingerprint();
  const run = harness.openRun({ goal: 'judge-v2-citation-probe', flags: { seed: SEED, limit, judgeVersion: 'judge-v2.4', model: 'none (computed in code)' }, models: {}, prompts: {},
    dataset: { ...harness.describeDataset(path.join(D.DATASET_DIR, 'development.json'), { version: 'v8-development' }), sha256: harness.sha256(fp.development + fp.fixtures) } });
  for (const r of rows) run.saveItem(r.caseId, r);
  run.finish(rows.map((r) => r.caseId));
  fs.writeFileSync(path.join(run.dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ dir: path.relative(harness.REPO_ROOT, run.dir), ...summary }, null, 2));
}

if (require.main === module) { try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); } }
module.exports = { possibleMoves, moveCitation };
