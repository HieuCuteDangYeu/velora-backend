'use strict';
/** Loads the v8 development cases, their fixtures (the evidence text with times) and saved answers. */
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT, sha256 } = require('../../lib/run-harness.cjs');

const BENCH = path.join(REPO_ROOT, '.benchmarks', 'rag-remediation-v8-20261027-01');
const DATASET_DIR = path.join(BENCH, 'dataset-v8-frame-reviewed-20261027-01');
const DEFAULT_RESPONSES = path.join(BENCH, 'evaluation-70af8622-final-20261029-01', 'cohort-v8-candidate', 'responses.jsonl');
// Answer types whose reference is a set of facts about the video (refusals, memory, tags and titles are not).
const CONTENT_TYPES = ['SEMANTIC_FACTS', 'SCENE_DESCRIPTION', 'MULTIMODAL_FACTS', 'MULTI_SOURCE_FACTS', 'QUOTE'];
const MAX_RANGE_CHARS = 6000;

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

function loadDevCases({ dir = DATASET_DIR } = {}) {
  const rows = readJson(path.join(dir, 'development.json'));
  const fixtures = readJson(path.join(dir, 'development-fixtures.json'));
  return rows.map((r) => ({
    id: r.id,
    question: r.input.question,
    referenceAnswer: r.expectedOutput.referenceAnswer ?? null,
    relevantEvidenceIds: r.expectedOutput.relevantEvidenceIds ?? [],
    answerType: r.metadata.answerType,
    bucket: r.metadata.bucket,
    split: r.metadata.split,
    language: r.metadata.language,
    fixture: fixtures[r.id],
    raw: r,
  }));
}

function datasetFingerprint({ dir = DATASET_DIR } = {}) {
  return {
    development: sha256(fs.readFileSync(path.join(dir, 'development.json'))),
    fixtures: sha256(fs.readFileSync(path.join(dir, 'development-fixtures.json'))),
  };
}

function loadResponses(file = DEFAULT_RESPONSES) {
  const map = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    map.set(r.caseId, { answer: String(r.output?.answer ?? ''), citations: r.output?.citations ?? [] });
  }
  return map;
}

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const evidenceItems = (fixture) => [...(fixture?.chunks ?? []), ...(fixture?.scenes ?? [])];

/**
 * Evidence of the same reel and type that lies mostly inside [start, end]: at least half of the shorter of the two spans
 * must overlap, so a neighbouring chunk that only grazes the range is left out. A point range or point evidence (a frame)
 * matches by containment.
 */
function textInRange(fixture, citation) {
  const start = num(citation.startTime);
  const end = num(citation.endTime ?? citation.startTime);
  const visual = citation.evidenceType === 'VISUAL';
  const hits = evidenceItems(fixture).filter((e) => {
    if (e.reelId !== citation.reelId) return false;
    if (visual !== (e.evidenceType === 'VISUAL')) return false;
    const s = num(e.startTime);
    const t = num(e.endTime ?? e.startTime);
    if (!Number.isFinite(s) || !Number.isFinite(start) || s > end || t < start) return false;
    const shorter = Math.min(t - s, end - start);
    return !(shorter > 0) || Math.min(end, t) - Math.max(start, s) >= 0.5 * shorter;
  });
  const text = hits.map((e) => `[${num(e.startTime)}s-${num(e.endTime)}s] ${String(e.evidenceText ?? e.chunkText ?? '').trim()}`).join('\n');
  return text.slice(0, MAX_RANGE_CHARS);
}

/** What the judge is told each citation points at. */
function citedRanges(fixture, citations) {
  return citations.map((c, i) => ({
    citation: i + 1, reelId: c.reelId, title: c.title ?? null, evidenceType: c.evidenceType, startSec: num(c.startTime), endSec: num(c.endTime ?? c.startTime),
    textInRange: textInRange(fixture, c) || '(no indexed text inside this range)',
  }));
}

/** The source text the reference answer was written from. */
function goldWindow(fixture, relevantEvidenceIds) {
  const ids = new Set(relevantEvidenceIds);
  const parts = evidenceItems(fixture).filter((e) => ids.has(e.id)).map((e) => `[${e.id} ${num(e.startTime)}s-${num(e.endTime)}s] ${String(e.evidenceText ?? e.chunkText ?? '').trim()}`);
  return parts.join('\n').slice(0, MAX_RANGE_CHARS * 2) || '(no gold window recorded)';
}

/** The gold evidence of a case as time ranges (a video frame is a single time). */
function goldIntervals(fixture, relevantEvidenceIds) {
  const ids = new Set(relevantEvidenceIds);
  return evidenceItems(fixture).filter((e) => ids.has(e.id) && Number.isFinite(num(e.startTime)))
    .map((e) => ({ reelId: e.reelId, startSec: num(e.startTime), endSec: num(e.endTime ?? e.startTime) }));
}

/** Content answer types with a reference, ordered by a seeded hash; the first `count` are the experiment's cases. */
function selectCases(cases, { count = 100, seed = 20261207 } = {}) {
  const eligible = cases.filter((c) => CONTENT_TYPES.includes(c.answerType) && c.referenceAnswer && c.fixture);
  const key = (c) => sha256(`${seed}:${c.id}`);
  const ordered = [...eligible].sort((a, b) => key(a).localeCompare(key(b)));
  return { eligible: eligible.length, selected: ordered.slice(0, count).sort((a, b) => a.id.localeCompare(b.id)) };
}

module.exports = { BENCH, DATASET_DIR, DEFAULT_RESPONSES, CONTENT_TYPES, loadDevCases, loadResponses, datasetFingerprint, textInRange, citedRanges, goldWindow, goldIntervals, selectCases };
