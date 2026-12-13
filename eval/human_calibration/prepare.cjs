#!/usr/bin/env node
'use strict';
/**
 * Human calibration of Judge v2.4: sample, judge capture, labelling page.
 *
 *   node eval/human_calibration/prepare.cjs sample    # picks 20 cases x 5 configs, writes sample.json (ids only) and the private key
 *   node eval/human_calibration/prepare.cjs capture   # re-runs the pinned judge on the 100 answers to keep ITS claim split and verdicts (resumable)
 *   node eval/human_calibration/prepare.cjs page      # writes labelling.html (all held-out text, outside git) from the template
 *   node eval/human_calibration/prepare.cjs all
 *
 * Why `capture`: the saved Goal 4b records hold only counts (claims, present/partial/absent), not the claim texts or nugget verdicts.
 * Labels must line up one to one with the judge's own claims and nuggets, so the judge is run again on exactly these answers with the same
 * pinned model, prompts and temperature 0, and the result is checked against the saved counts. Held-out text stays in PRIVATE_DIR.
 */
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib.cjs');

const SAMPLE_JSON = path.join(L.REPO_ROOT, 'eval/results/human-calibration/sample.json');

function loadCases() {
  const D = require('../judge_v2/lib/data.cjs'); // BENCH is under REPO_ROOT/.benchmarks
  const lib = require('../gen_ablation/lib.cjs');
  void D;
  return new Map(lib.loadHeldOut().map((c) => [c.id, c]));
}

function loadFrozenNuggets() {
  const { loadNuggets } = require('../judge_v2/nuggets.cjs');
  const doc = loadNuggets({ set: 'heldout-68' }); // refuses a draft or an edited file
  const expected = L.readJson(path.join(L.REPO_ROOT, 'eval/nuggets/heldout-68.sha256.json'));
  if (doc.contentHash !== expected.contentHash) throw new Error('held-out nugget content hash differs from eval/nuggets/heldout-68.sha256.json');
  for (const [name, hash] of Object.entries(expected.files)) {
    const file = path.join(L.REPO_ROOT, 'eval/nuggets', name);
    if (L.sha256(fs.readFileSync(file)) !== hash) throw new Error(`${name} differs from its recorded sha256`);
  }
  return doc;
}

function sample() {
  const { work, scoreRun, archiveSha256 } = L.ensureArchive();
  const judged = L.loadJudgeRecords(work, scoreRun);
  const caseType = new Map();
  for (const r of judged.values()) if (r.judgedType) caseType.set(r.caseId, r.answerType);
  const caseIds = [...caseType.keys()].sort();
  for (const cfg of L.CONFIGS) for (const id of caseIds) if (!judged.get(`${cfg}|${id}`)?.judgedType) throw new Error(`case ${id} is not judged for ${cfg}`);
  const byType = {};
  for (const id of caseIds) (byType[caseType.get(id)] ||= []).push(id);
  const sizes = Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, v.length]));
  const seats = L.allocate(sizes, L.SAMPLE_CASES, { SCENE_DESCRIPTION: L.SCENE_CASES });
  const strata = {};
  for (const [type, n] of Object.entries(seats)) strata[type] = L.seededOrder(byType[type], L.SEED, 'case:').slice(0, n).sort();
  const chosen = Object.values(strata).flat().sort();
  const items = L.seededOrder(chosen.flatMap((id) => L.CONFIGS.map((cfg) => `${cfg}|${id}`)), L.SEED, 'item:')
    .map((key, i) => ({ itemId: `HC-${String(i + 1).padStart(3, '0')}`, key }));
  const doc = { description: 'Human calibration of Judge v2.4: sampled held-out cases (ids only). Items = these cases x the five configs, shuffled by a seeded hash; the order and the config of each item are in the private key.',
    seed: L.SEED, configs: L.CONFIGS, judgedCases: caseIds.length, casesByType: sizes, seatsByType: seats, strata, cases: chosen, items: items.length,
    source: { generationRun: path.basename(L.GOAL_4B), archiveSha256, judgeRun: scoreRun } };
  L.writeJson(SAMPLE_JSON, doc);
  const key = { seed: L.SEED, sampleSha256: L.sha256(fs.readFileSync(SAMPLE_JSON)), items: items.map(({ itemId, key: k }) => { const [config, caseId] = k.split('|'); return { itemId, config, caseId, category: caseType.get(caseId) }; }) };
  L.writeJson(L.privatePath('key.json'), key);
  console.log(JSON.stringify({ seatsByType: seats, cases: chosen.length, items: items.length }, null, 2));
}

async function capture() {
  const { work, scoreRun, generationRun } = L.ensureArchive();
  const key = L.readJson(L.privatePath('key.json'));
  const answers = L.loadAnswers(work, generationRun);
  const judgedRecords = L.loadJudgeRecords(work, scoreRun);
  const cases = loadCases();
  const nuggetDoc = loadFrozenNuggets();
  const J = require('../judge_v2/judge.cjs');
  const D = require('../judge_v2/lib/data.cjs');
  const judge = J.pinnedJudge();
  const file = L.privatePath('capture.json');
  const done = fs.existsSync(file) ? L.readJson(file) : { settings: { version: J.SETTINGS.version, model: J.SETTINGS.judge.model, temperature: 0 }, items: {} };
  const todo = key.items.filter((it) => !done.items[it.itemId]);
  let next = 0; let stop = false;
  const worker = async () => {
    while (!stop) {
      const it = todo[next++]; if (!it) return;
      const id = `${it.config}|${it.caseId}`;
      const c = cases.get(it.caseId); const ans = answers.get(id); const saved = judgedRecords.get(id);
      const nuggets = nuggetDoc.cases[it.caseId].nuggets;
      const rec = { id, answered: !(saved.abstained || !String(ans.answer).trim()) };
      if (rec.answered) {
        try {
          const ranges = D.citedRanges(c.fixture, ans.citations ?? []);
          const cl = await J.judgeClaims(judge, { question: c.question, answer: ans.answer, ranges });
          const ng = await J.judgeNuggets(judge, { question: c.question, answer: ans.answer, goldWindow: D.goldWindow(c.fixture, c.relevantEvidenceIds), nuggets });
          rec.claims = cl.claims_list.map((x) => ({ claim: x.claim, reason: x.reason, verdict: x.verdict }));
          rec.nuggets = ng.verdicts.map((v) => ({ id: v.id, reason: v.reason, verdict: v.verdict }));
          rec.faithfulness = cl.faithfulness; rec.recall = ng.recall;
        } catch (error) {
          if (error.quota) { console.error(`stopping: ${error.message}\nrun the same command again to resume`); stop = true; return; }
          throw error;
        }
      }
      done.items[it.itemId] = rec;
      L.writeJson(file, done);
      process.stderr.write(`\r${Object.keys(done.items).length}/${key.items.length}`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  process.stderr.write('\n');
  if (Object.keys(done.items).length < key.items.length) process.exit(3);
  // Check against the saved Goal 4b record: claim count (exact unless the record was borderline-rejudged) and nugget tallies of the first sample.
  const tally = { items: 0, answered: 0, claimCountSame: 0, claimCountComparable: 0, nuggetTallySame: 0, faithfulnessWithin005: 0, faithfulnessComparable: 0 };
  for (const it of key.items) {
    const rec = done.items[it.itemId]; const saved = judgedRecords.get(`${it.config}|${it.caseId}`); tally.items += 1;
    if (!rec.answered) continue; tally.answered += 1;
    if (!saved.rejudged) { tally.claimCountComparable += 1; if (rec.claims.length === saved.claims) tally.claimCountSame += 1; }
    const counts = { present: 0, partial: 0, absent: 0 }; for (const v of rec.nuggets) counts[v.verdict] += 1;
    if (saved.nuggetCounts && ['present', 'partial', 'absent'].every((k) => counts[k] === saved.nuggetCounts[k])) tally.nuggetTallySame += 1;
    if (typeof saved.faithfulness === 'number' && typeof rec.faithfulness === 'number') { tally.faithfulnessComparable += 1; if (Math.abs(saved.faithfulness - rec.faithfulness) <= 0.05) tally.faithfulnessWithin005 += 1; }
  }
  done.reproduction = tally;
  L.writeJson(file, done);
  console.log(JSON.stringify(tally, null, 2));
}

function page() {
  const { work, scoreRun, generationRun } = L.ensureArchive();
  const key = L.readJson(L.privatePath('key.json'));
  const cap = L.readJson(L.privatePath('capture.json'));
  const answers = L.loadAnswers(work, generationRun);
  const cases = loadCases();
  const nuggetDoc = loadFrozenNuggets();
  const D = require('../judge_v2/lib/data.cjs');
  const items = key.items.map((it) => {
    const c = cases.get(it.caseId); const ans = answers.get(`${it.config}|${it.caseId}`); const rec = cap.items[it.itemId];
    return {
      itemId: it.itemId, question: c.question, answer: ans.answer,
      citations: D.citedRanges(c.fixture, ans.citations ?? []).map((r) => ({ n: r.citation, title: r.title, type: r.evidenceType, start: r.startSec, end: r.endSec, text: r.textInRange })),
      claims: (rec.claims ?? []).map((x) => x.claim),                       // texts only: no verdict, no reason
      nuggets: nuggetDoc.cases[it.caseId].nuggets.map((n) => ({ id: n.id, text: n.text })), // importance stays hidden
    };
  });
  const data = { format: 'velora-human-calibration-page-v1', sampleSha256: key.sampleSha256, items };
  const { html, dataSha, pageSha } = require('./build_page.cjs').renderPage(data);
  const out = L.privatePath('labelling.html');
  fs.writeFileSync(out, html, { mode: 0o600 });
  fs.writeFileSync(L.privatePath('items.json'), JSON.stringify(data), { mode: 0o600 }); // for the analysis leak check
  key.pageDataSha256 = dataSha; key.pageSha256 = pageSha;
  L.writeJson(L.privatePath('key.json'), key);
  console.log(JSON.stringify({ page: out, items: items.length, claims: items.reduce((a, i) => a + i.claims.length, 0), nuggets: items.reduce((a, i) => a + i.nuggets.length, 0), pageDataSha256: dataSha }, null, 2));
}

/** Everything the analysis needs from the archive, flattened once (scores and counts only, no text). */
function exportJudgeRecords() {
  const { work, scoreRun } = L.ensureArchive();
  const rows = [...L.loadJudgeRecords(work, scoreRun).values()].filter((r) => r.judgedType && L.CONFIGS.includes(r.config))
    .map((r) => ({ config: r.config, caseId: r.caseId, answerType: r.answerType, abstained: r.abstained, faithfulness: r.faithfulness ?? null, nuggetRecall: r.nuggetRecall ?? null,
      combined: r.combined ?? null, pass: r.pass ?? null, rejudged: Boolean(r.rejudged), claims: r.claims ?? null, nuggetCounts: r.nuggetCounts ?? null }))
    .sort((a, b) => `${a.config}|${a.caseId}`.localeCompare(`${b.config}|${b.caseId}`));
  L.writeJson(L.privatePath('judge_records.json'), { judgeRun: scoreRun, rows });
  const nuggetDoc = loadFrozenNuggets();
  const key = L.readJson(L.privatePath('key.json'));
  L.writeJson(L.privatePath('nugget_weights.json'), Object.fromEntries([...new Set(key.items.map((i) => i.caseId))].map((id) => [id, nuggetDoc.cases[id].nuggets.map((n) => ({ id: n.id, importance: n.importance }))])));
  console.log(`judge_records.json: ${rows.length} rows`);
}

(async () => {
  const cmd = process.argv[2];
  const run = { sample, capture, page, records: exportJudgeRecords, all: async () => { sample(); await capture(); exportJudgeRecords(); page(); } }[cmd];
  if (!run) { console.error('usage: prepare.cjs sample|capture|records|page|all'); process.exit(2); }
  await run();
})().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
