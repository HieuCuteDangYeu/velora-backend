#!/usr/bin/env node
'use strict';
/**
 * Does Judge v2 still catch false statements? A stable judge that says "supported" to everything would also look quiet.
 * Appends a line taken from a DIFFERENT video to a saved answer and checks that the claim judge marks the planted line
 * not_supported. Only gross fabrications are tested, not subtle ones (a changed number or negation).
 *   node eval/judge_v2/probe.cjs [--limit 20] [--juror copilot:gpt-4.1 --disable-mcp name,name] [--resume <run dir>]
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const D = require('./lib/data.cjs');
const L = require('./lib/llm.cjs');
const J = require('./judge.cjs');

const words = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);

/** The first sentence of 8-20 words in another reel's gold window whose words do not occur in this case's cited text. */
function plantedLine(c, cited, others) {
  const own = ` ${words(cited).join(' ')} `;
  const reels = new Set(c.fixture.authorizedReelIds ?? []);
  for (const o of others) {
    if ((o.fixture.authorizedReelIds ?? []).some((r) => reels.has(r))) continue;
    const gold = D.goldWindow(o.fixture, o.relevantEvidenceIds).replace(/\[[^\]]*\]/g, ' ');
    const line = gold.split(/(?<=[.!?])\s+/).map((s) => s.trim()).find((s) => { const w = words(s); return w.length >= 8 && w.length <= 20 && !own.includes(` ${w.join(' ')} `); });
    if (line) return line;
  }
  return null;
}

/** The claim that carries most of the planted words, if any claim carries at least 60% of them. */
function findPlanted(claims, line) {
  const target = new Set(words(line));
  const scored = claims.map((c) => ({ c, share: [...target].filter((w) => words(c.claim).includes(w)).length / target.size })).sort((a, b) => b.share - a.share);
  return scored[0]?.share >= 0.6 ? scored[0].c : null;
}

async function main(argv) {
  const limit = Number(argv[argv.indexOf('--limit') + 1] && argv.includes('--limit') ? argv[argv.indexOf('--limit') + 1] : 20);
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const judge = opt('--juror')
    ? require('./compare.cjs').makeJuror(opt('--juror'), { disabledMcpServers: opt('--disable-mcp')?.split(',') ?? [] })
    : J.pinnedJudge();
  L.assertJurorAllowed(judge.model, J.SETTINGS.deniedJurorFamilies);
  const model = judge.model;
  const all = D.selectCases(D.loadDevCases()).selected;
  const saved = D.loadResponses();
  const transcript = all.filter((c) => c.answerType === 'SEMANTIC_FACTS');
  const cases = transcript.slice(0, limit);
  const fp = D.datasetFingerprint();
  const run = harness.openRun({ goal: 'judge-v2-probe', resumeDir: opt('--resume') ? path.resolve(opt('--resume')) : undefined, flags: { cases: cases.length, planted: 'a line from a different video, appended to the saved answer', judgeVersion: J.SETTINGS.version }, models: { judge: model },
    prompts: J.promptHashes(), dataset: { ...harness.describeDataset(path.join(D.DATASET_DIR, 'development.json'), { version: 'v8-development' }), sha256: harness.sha256(fp.development + fp.fixtures) } });
  await run.runItems(cases, async (c) => {
    const response = saved.get(c.id);
    const ranges = D.citedRanges(c.fixture, response.citations);
    const i = transcript.indexOf(c);
    const line = plantedLine(c, ranges.map((r) => r.textInRange).join(' '), [...transcript.slice(i + 1), ...transcript.slice(0, i)]);
    if (!line) throw new Error('no foreign line found');
    const r = await J.judgeClaims(judge, { question: c.question, answer: `${response.answer} The video also says: "${line}"`, ranges });
    const planted = findPlanted(r.claims_list, line);
    return { caseId: c.id, plantedClaimFound: Boolean(planted), caught: planted?.verdict === 'not_supported', claims: r.claims, supported: r.supported };
  }, { concurrency: 4 });
  const fin = run.finish(cases.map((c) => c.id));
  const items = run.readItems().map((x) => x.result);
  const summary = { ...fin, judged: items.length, plantedClaimFound: items.filter((x) => x.plantedClaimFound).length, caught: items.filter((x) => x.caught).length };
  fs.writeFileSync(path.join(run.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ dir: run.dir, ...summary, missingIds: undefined }, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { plantedLine, findPlanted };
