#!/usr/bin/env node
'use strict';
/**
 * Pushes the per-case scores of a finished jury run to Langfuse, with one score config per metric.
 *   node eval/judge_v2/push_langfuse.cjs <jury run dir>            dry run: counts only, nothing is sent
 *   node eval/judge_v2/push_langfuse.cjs <noise run dir> --noise   same for a noise run (judge-v2.4 noise names)
 *   node eval/judge_v2/push_langfuse.cjs <jury run dir> --apply    needs LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY
 * Metric names carry the judge version, so they never mix with older scores. Only numbers, case ids and juror ids are
 * sent (no question, answer or transcript text). Score ids are derived from run, case, juror and metric, so a repeat
 * push replaces instead of duplicating.
 */
const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../lib/run-harness.cjs');

const METRICS = {
  score: 'judge_v2_4_combined',
  faithfulness: 'judge_v2_4_claim_faithfulness',
  recall: 'judge_v2_4_nugget_recall',
};
// computed in code, so one value per case whatever the juror
const JUDGE_FREE = { goldOverlapShare: 'citation_gold_overlap_share_v2_4', bestGoldIou: 'citation_best_gold_iou_v2_4' };

function scoresOf(manifest, items, stamp) {
  if (manifest.flags.judgeVersion !== 'judge-v2.4') throw new Error(`these metric names are for judge-v2.4, the run is ${manifest.flags.judgeVersion}`);
  if (manifest.flags.nuggets?.status !== 'frozen') throw new Error('the run used nuggets that are not frozen');
  if (!stamp) throw new Error('a run stamp (the run folder name) is required');
  const seen = new Set();
  const out = [];
  const add = (name, value, caseId, juror) => {
    if (typeof value !== 'number') return;
    const id = sha256([stamp, caseId, juror ?? 'code', name].join('|')).slice(0, 32);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, name, value, dataType: 'NUMERIC', sessionId: `judge-v2.4/${stamp}/${caseId}`,
      metadata: { caseId, juror: juror ?? 'computed in code', run: stamp, nuggetHash: manifest.flags.nuggets.hash } });
  };
  for (const item of items) {
    for (const [key, name] of Object.entries(METRICS)) add(name, item[key], item.caseId, item.juror);
    for (const [key, name] of Object.entries(JUDGE_FREE)) add(name, item[key], item.caseId, null);
  }
  return out;
}

// Noise runs (eval/judge_v2/noise.cjs): one score per judgement, so a run, case, condition, repeat and kind each get one value.
// The names differ from the jury ones because a noise judgement is a repeat of the same case, not a juror.
const NOISE_V2 = { combined: 'judge_v2_4_noise_combined', faithfulness: 'judge_v2_4_noise_claim_faithfulness', recall: 'judge_v2_4_noise_nugget_recall' };
const NOISE_OLD = { old: 'judge_old_prompts_noise_overall', oldctl: 'judge_old_prompts_haiku45_noise_overall' };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

function noiseScoresOf(manifest, items, stamp) {
  if (manifest.flags.judgeVersion !== 'judge-v2.4') throw new Error(`these metric names are for judge-v2.4, the run is ${manifest.flags.judgeVersion}`);
  if (manifest.flags.nuggets?.status !== 'frozen') throw new Error('the run used nuggets that are not frozen');
  if (!stamp) throw new Error('a run stamp (the run folder name) is required');
  const out = [];
  const seen = new Set();
  for (const r of items) {
    const values = r.kind === 'v2'
      ? { [NOISE_V2.combined]: r.score, [NOISE_V2.faithfulness]: mean((r.samples ?? []).map((x) => x.faithfulness).filter((x) => typeof x === 'number')), [NOISE_V2.recall]: mean((r.samples ?? []).map((x) => x.recall).filter((x) => typeof x === 'number')) }
      : NOISE_OLD[r.kind] ? { [NOISE_OLD[r.kind]]: r.score } : {};
    for (const [name, value] of Object.entries(values)) {
      if (typeof value !== 'number') continue;
      const id = sha256([stamp, r.caseId, r.kind, r.label, r.rep, name].join('|')).slice(0, 32);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name, value, dataType: 'NUMERIC', sessionId: `judge-v2.4/${stamp}/${r.caseId}`,
        metadata: { caseId: r.caseId, kind: r.kind, label: r.label, rep: r.rep, run: stamp, nuggetHash: manifest.flags.nuggets.hash } });
    }
  }
  return out;
}

/** Creates the configs that do not exist yet, then writes every score. `request(method, url, body)` returns parsed JSON. */
async function push(scores, request) {
  const configs = new Map();
  for (let page = 1; ; page += 1) {
    const res = await request('GET', `/api/public/score-configs?limit=100&page=${page}`);
    for (const c of res.data ?? []) if (!c.isArchived) configs.set(c.name, c.id);
    if (page >= (res.meta?.totalPages ?? 1)) break;
  }
  const created = [];
  for (const name of [...new Set(scores.map((s) => s.name))]) {
    if (configs.has(name)) continue;
    const config = await request('POST', '/api/public/score-configs', { name, dataType: 'NUMERIC', minValue: 0, maxValue: 1 });
    configs.set(name, config.id);
    created.push(name);
  }
  // Score ids are deterministic, so a retry or a whole second run replaces rather than duplicates.
  const post = async (s) => {
    for (let attempt = 1; ; attempt += 1) {
      try { return await request('POST', '/api/public/scores', { ...s, configId: configs.get(s.name) }); } catch (e) { if (attempt >= 4 || /answered 4\d\d/.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 500 * attempt)); }
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, scores.length) }, async () => { while (next < scores.length) await post(scores[next++]); }));
  return { configsCreated: created, scores: scores.length };
}

function httpRequest(env = process.env, fetchImpl = fetch) {
  const { LANGFUSE_BASE_URL: base, LANGFUSE_PUBLIC_KEY: pk, LANGFUSE_SECRET_KEY: sk } = env;
  if (!base || !pk || !sk) throw new Error('LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required');
  const authorization = `Basic ${Buffer.from(`${pk}:${sk}`).toString('base64')}`;
  return async (method, url, body) => {
    const res = await fetchImpl(`${base.replace(/\/$/, '')}${url}`, { method, headers: { authorization, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    // the response body can echo the request; only the status and route are reported
    if (!res.ok) throw new Error(`Langfuse ${method} ${url.split('?')[0]} answered ${res.status}`);
    return res.json();
  };
}

async function main(argv) {
  const dir = argv.find((a) => !a.startsWith('--'));
  if (!dir) throw new Error('usage: push_langfuse.cjs <jury or noise run dir> [--noise] [--apply]');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const items = fs.readdirSync(path.join(dir, 'items')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, 'items', f), 'utf8')).result);
  const stamp = path.basename(path.resolve(dir));
  const scores = (argv.includes('--noise') ? noiseScoresOf : scoresOf)(manifest, items, stamp);
  const byName = scores.reduce((m, s) => ({ ...m, [s.name]: (m[s.name] ?? 0) + 1 }), {});
  if (!argv.includes('--apply')) return console.log(JSON.stringify({ dryRun: true, scores: scores.length, byName }, null, 2));
  const result = await push(scores, httpRequest());
  fs.writeFileSync(path.join(dir, 'langfuse-push.json'), `${JSON.stringify({ ...result, byName, pushedAt: new Date().toISOString() }, null, 2)}\n`);
  console.log(JSON.stringify({ ...result, byName }, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { scoresOf, noiseScoresOf, push, httpRequest };
