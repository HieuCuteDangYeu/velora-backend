#!/usr/bin/env node
/* Transcript text of the benchmark reels of one arm, and how it scores against the reference captions.
 *
 *   node eval/transcription/transcript-accuracy.cjs fetch --map <reel-map.json> --arm <name> --out <dir outside the repo>
 *       reads AudioSegmentCheckpoint of each reel's newest COMPLETED attempt over ssh (read-only SQL), writes <out>/<arm>.json
 *   node eval/transcription/transcript-accuracy.cjs score --a <dir>/<armA>.json --b <dir>/<armB>.json \
 *       --reference <diverse test-data dir>/reference --cases eval/rag/datasets/rag-diverse-v1.jsonl --out <results dir>
 *       writes transcript_accuracy.csv: per fixture, provider check, word counts, error rate against manual reference captions,
 *       and the edit distance between the two arms (all fixtures).
 *
 * Error rate = Levenshtein distance / reference length, on normalised tokens (lower case, NFKC, punctuation removed).
 * Words for space-separated languages, characters for Korean. Only manual reference captions are used for the error rate:
 * the auto-captions are themselves a recogniser output, so they can only support the arm-to-arm distance. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const HOST = arg('ssh', 'velora-homelab');
const INDEXING = { container: 'microservices-boilerplate-reel-indexing-postgres-1', db: 'reel_indexing' };

function sql(text) {
  const remote = `export PATH=$PATH:/usr/local/bin; docker exec -i ${INDEXING.container} sh -c 'PGAPPNAME=paper-sql PGOPTIONS="-c default_transaction_read_only=on" psql -U "$POSTGRES_USER" -d ${INDEXING.db} -At'`;
  return execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, remote], { encoding: 'utf8', input: text, timeout: 120000, maxBuffer: 256 * 1024 * 1024 });
}
const rowsJson = (query) => sql(`select row_to_json(t) from (${query}) t;`).split('\n').filter(Boolean).map((l) => JSON.parse(l));

function newestReel(map, fixtureId) {
  const done = (map.entries?.[fixtureId] ?? []).filter((e) => e.success);
  return done.length ? done[done.length - 1].reelId : null;
}

function fetchArm() {
  const map = JSON.parse(fs.readFileSync(arg('map'), 'utf8'));
  const out = { arm: arg('arm'), fetchedAt: new Date().toISOString(), fixtures: {} };
  for (const fixtureId of Object.keys(map.entries)) {
    const reelId = newestReel(map, fixtureId);
    if (!reelId) continue;
    if (!/^[0-9a-f-]{36}$/.test(reelId)) throw new Error(`unexpected reel id ${reelId}`);
    const attempt = rowsJson(`select "indexAttemptId" from "IndexingAttempt" where "reelId"='${reelId}' and status='COMPLETED' order by "createdAt" desc limit 1`)[0];
    if (!attempt) { out.fixtures[fixtureId] = { reelId, error: 'no COMPLETED attempt' }; continue; }
    const segs = rowsJson(`select "segmentNumber" n, provider, "transcriptionModel" model, "transcriptionVersion" version, status, "transcriptText" text from "AudioSegmentCheckpoint" where "indexAttemptId"='${attempt.indexAttemptId}' order by "segmentNumber"`);
    out.fixtures[fixtureId] = {
      reelId, indexAttemptId: attempt.indexAttemptId, segments: segs.length,
      identities: [...new Set(segs.map((s) => `${s.provider}/${s.model}/${s.version}`))],
      statuses: [...new Set(segs.map((s) => s.status))],
      text: segs.map((s) => s.text || '').join(' '),
    };
    console.log(fixtureId, segs.length, out.fixtures[fixtureId].identities.join(','));
  }
  fs.mkdirSync(arg('out'), { recursive: true });
  fs.writeFileSync(path.join(arg('out'), `${out.arm}.json`), JSON.stringify(out));
}

const normalise = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s, unit) => (unit === 'char' ? [...normalise(s).replace(/\s+/g, '')] : normalise(s).split(' ').filter(Boolean));

function distance(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const ids = new Map(); const id = (t) => { if (!ids.has(t)) ids.set(t, ids.size); return ids.get(t); };
  const x = Int32Array.from(a, id); const y = Int32Array.from(b, id);
  let prev = new Int32Array(y.length + 1); let cur = new Int32Array(y.length + 1);
  for (let j = 0; j <= y.length; j++) prev[j] = j;
  for (let i = 1; i <= x.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const sub = prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1);
      const del = prev[j] + 1; const ins = cur[j - 1] + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : (del < ins ? del : ins);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[y.length];
}

function score() {
  const a = JSON.parse(fs.readFileSync(arg('a'), 'utf8')); const b = JSON.parse(fs.readFileSync(arg('b'), 'utf8'));
  const refDir = arg('reference');
  const cases = fs.readFileSync(arg('cases'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const tier = new Map(); const lang = new Map();
  for (const r of cases) { tier.set(r.fixtureId, r.referenceTier); lang.set(r.fixtureId, r.stratum.language); }
  const header = ['fixture', 'language', 'reference_tier', 'unit', `${a.arm}_identity`, `${b.arm}_identity`, `${a.arm}_tokens`, `${b.arm}_tokens`, 'reference_tokens', `${a.arm}_error_rate`, `${b.arm}_error_rate`, 'arm_distance_rate'];
  const lines = [header.join(',')];
  for (const fixtureId of Object.keys(a.fixtures)) {
    const fa = a.fixtures[fixtureId]; const fb = b.fixtures[fixtureId];
    if (!fa?.text || !fb?.text) continue;
    const l = lang.get(fixtureId) || ''; const unit = l === 'ko' ? 'char' : 'word';
    const ta = tokens(fa.text, unit); const tb = tokens(fb.text, unit);
    let ref = null; let ea = ''; let eb = '';
    if (tier.get(fixtureId) === 'manual') {
      const file = path.join(refDir, `${fixtureId.replace(/^diverse-/, '')}.json`);
      ref = tokens(JSON.parse(fs.readFileSync(file, 'utf8')).referenceSegments.map((s) => s.text).join(' '), unit);
      ea = (distance(ta, ref) / ref.length).toFixed(4); eb = (distance(tb, ref) / ref.length).toFixed(4);
    }
    const dab = (distance(ta, tb) / Math.max(ta.length, tb.length)).toFixed(4);
    lines.push([fixtureId, l, tier.get(fixtureId), unit, fa.identities.join('+'), fb.identities.join('+'), ta.length, tb.length, ref ? ref.length : '', ea, eb, dab].join(','));
  }
  fs.mkdirSync(arg('out'), { recursive: true });
  fs.writeFileSync(path.join(arg('out'), 'transcript_accuracy.csv'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
}

const cmd = process.argv[2];
if (cmd === 'fetch') fetchArm(); else if (cmd === 'score') score(); else throw new Error('usage: fetch|score');
