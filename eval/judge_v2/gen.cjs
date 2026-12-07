#!/usr/bin/env node
'use strict';
/**
 * Answer regeneration for the noise experiment, with the local Ollama model (no hosted key is used).
 * Retrieval is frozen: the evidence is the reranked chunks recorded in the saved replay trace, and the citations are the
 * saved ones. This is NOT the production answer pipeline or its answer model; it measures how much a re-run of an
 * answer model moves the judged score, and the report says so.
 *   node eval/judge_v2/gen.cjs [--reps 3] [--conditions t0,t0.7] [--model gemma4:e2b-it-qat] [--resume <dir>]
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const D = require('./lib/data.cjs');
const L = require('./lib/llm.cjs');
const J = require('./judge.cjs');

const PROMPT_FILE = path.join(__dirname, 'prompts', 'gen', 'answer.txt');
const MAX_EVIDENCE = 4;
const CONDITIONS = { t0: { temperature: 0 }, 't0.7': { temperature: 0.7 } };

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) { a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; }
  return a;
}

/** Evidence the saved replay answered from: its reranked chunks, in order, with their time range and text. */
function evidenceFor(c, trace) {
  const byId = new Map([...(c.fixture.chunks ?? []), ...(c.fixture.scenes ?? [])].map((e) => [e.id, e]));
  const ids = (trace?.rerankedChunkIds?.length ? trace.rerankedChunkIds : trace?.retrievedChunkIds ?? []).slice(0, MAX_EVIDENCE);
  return ids.map((id) => byId.get(id)).filter(Boolean).map((e) => ({
    title: e.title, kind: e.evidenceType === 'VISUAL' ? 'frame' : 'transcript', startSec: Number(e.startTime), endSec: Number(e.endTime),
    text: String(e.evidenceText ?? e.chunkText ?? '').slice(0, 2500),
  }));
}

function loadTraces(file = D.DEFAULT_RESPONSES) {
  const m = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) if (line.trim()) { const r = JSON.parse(line); m.set(r.caseId, r.trace); }
  return m;
}

async function ollamaChat({ baseUrl, model, system, user, options, timeoutMs = 180_000 }) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model, stream: false, think: false, options: { num_ctx: 4096, ...options }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`ollama ${res.status}`);
  const body = await res.json();
  const text = String(body?.message?.content ?? '').trim();
  if (!text) throw new Error('ollama returned an empty answer');
  return text;
}

async function main(argv) {
  const args = parseArgs(argv);
  const reps = Number(args.reps ?? 3);
  const conditions = String(args.conditions ?? 't0,t0.7').split(',');
  for (const c of conditions) if (!CONDITIONS[c]) throw new Error(`unknown condition ${c}`);
  const model = String(args.model ?? 'gemma4:e2b-it-qat');
  const baseUrl = String(args['base-url'] ?? 'http://127.0.0.1:11434');
  const system = fs.readFileSync(PROMPT_FILE, 'utf8').trim();
  const cases = D.selectCases(D.loadDevCases(), { count: Number(args.count ?? 100) }).selected;
  const traces = loadTraces();
  const saved = D.loadResponses();
  const fp = D.datasetFingerprint();
  const run = harness.openRun({
    goal: 'judge-v2-generation', resumeDir: args.resume,
    flags: { conditions, reps, think: false, numCtx: 4096, evidence: `top ${MAX_EVIDENCE} reranked chunks from the saved replay trace`, citations: 'saved replay citations (retrieval frozen)', cases: cases.length },
    models: { generator: `ollama:${model}`, note: 'local stand-in; not the production answer model' },
    prompts: { 'prompts/gen/answer.txt': harness.sha256(system).slice(0, 16) },
    dataset: { ...harness.describeDataset(path.join(D.DATASET_DIR, 'development.json'), { version: 'v8-development' }), sha256: harness.sha256(fp.development + fp.fixtures) },
  });
  const planned = cases.flatMap((c) => conditions.flatMap((cond) => Array.from({ length: reps }, (_, i) => ({ id: `${cond}|rep${i + 1}|${c.id}`, c, cond }))));
  const stats = await run.runItems(planned, async ({ c, cond }) => {
    const evidence = evidenceFor(c, traces.get(c.id));
    const user = `EVIDENCE:\n${JSON.stringify(evidence)}\n\nQUESTION: ${c.question}`;
    const answer = await ollamaChat({ baseUrl, model, system, user, options: CONDITIONS[cond] });
    return { caseId: c.id, condition: cond, answer, citations: saved.get(c.id).citations, evidenceItems: evidence.length };
  }, { concurrency: Number(args.concurrency ?? 2), onProgress: ({ finished, todo }) => process.stderr.write(`\r${finished}/${todo}`) });
  process.stderr.write('\n');
  const fin = run.finish(planned.map((p) => p.id));
  console.log(JSON.stringify({ dir: run.dir, ...fin, ...stats }, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { evidenceFor, loadTraces, ollamaChat, CONDITIONS };
