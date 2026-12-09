#!/usr/bin/env node
'use strict';
/**
 * Step 1 of Goal 2b: the query strings production's router/planner actually sent to retrieval, for the dev questions of
 * rag-diverse-v1, read from the Langfuse `rag.workflow` traces of the e2e runs (scripts/ops/run-diverse-e2e.cjs; each question
 * ran in its own conversation, and the trace's sessionId is that conversation id). Read-only: observations are only fetched.
 *
 *   LANGFUSE_PUBLIC_KEY=.. LANGFUSE_SECRET_KEY=.. LANGFUSE_BASE_URL=.. \
 *   node eval/retrieval_ablation/langfuse_queries.cjs --out queries.json [--runs a.json,b.json] [--cases rag-diverse-v1.jsonl]
 *
 * Output: { generatedAt, stats, queries: { caseId: { queries, mode, conversationId, traceId, runFile, redacted } } } plus a
 * `queries.collect.json` next to it ({caseId: first query}) that `collect.cjs --query-source` reads.
 * Only questions whose plan is REEL_HYBRID and whose query text is present go into the collect file: REEL_VECTOR plans never send
 * query text to the keyword branch, and a redacted string is not a query.
 */
const fs = require('node:fs');
const path = require('node:path');
const { selectSplit } = require('../lib/splits.cjs');
const sem = require('../rag/semantic-live-eval-lib.cjs');

/** Newest recorded conversation per dev question across the e2e result files (oldest file first, so later runs win). */
function conversationsByCase(files, devIds) {
  const byCase = new Map();
  for (const file of [...files].sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)) {
    let items;
    try { items = JSON.parse(fs.readFileSync(file, 'utf8')).items ?? []; } catch { continue; }
    for (const x of items) if (devIds.has(x.id) && x.conversationId) byCase.set(x.id, { conversationId: x.conversationId, runFile: path.basename(file) });
  }
  return byCase;
}

/** What one `rag.workflow` snapshot says about retrieval: the last trace of the conversation that planned a search. */
function planFromTraces(traces) {
  const planned = traces
    .map((t) => ({ t, plan: t?.workflowMetrics?.diagnostics?.retrievalPlanActual }))
    .filter(({ plan }) => plan && plan.mode && plan.mode !== 'NONE')
    .sort((a, b) => new Date(a.t.createdAt) - new Date(b.t.createdAt));
  if (!planned.length) return null;
  const { t, plan } = planned[planned.length - 1];
  const raw = Array.isArray(plan.queries) && plan.queries.length ? plan.queries : plan.query ? [plan.query] : [];
  const redacted = raw.some((q) => typeof q !== 'string' || q.trim() === '' || q === '[REDACTED]');
  return { queries: redacted ? [] : raw.map((q) => q.trim()), mode: plan.mode, traceId: t.id, redacted, searchLimit: plan.searchLimit ?? null };
}

async function extract({ casesFile, runFiles, loadSessionTraces }) {
  const all = sem.parseJsonl(fs.readFileSync(casesFile, 'utf8'));
  const dev = selectSplit(all, 'dev').filter((r) => r.status === 'REVIEWED' && r.review?.verdict === 'answered');
  const convs = conversationsByCase(runFiles, new Set(dev.map((r) => r.id)));
  const queries = {};
  const stats = { devQuestions: dev.length, withConversation: convs.size, withTrace: 0, withRetrievalPlan: 0, hybrid: 0, vector: 0, redacted: 0, noTrace: 0 };
  for (const row of dev) {
    const c = convs.get(row.id);
    if (!c) continue;
    const traces = await loadSessionTraces([c.conversationId]);
    if (!traces.length) { stats.noTrace += 1; continue; }
    stats.withTrace += 1;
    const p = planFromTraces(traces);
    if (!p) continue;
    stats.withRetrievalPlan += 1;
    if (p.redacted) stats.redacted += 1;
    if (p.mode === 'REEL_HYBRID') stats.hybrid += 1; else if (p.mode === 'REEL_VECTOR') stats.vector += 1;
    queries[row.id] = { ...p, conversationId: c.conversationId, runFile: c.runFile };
  }
  const collect = Object.fromEntries(Object.entries(queries).filter(([, q]) => q.mode === 'REEL_HYBRID' && q.queries.length).map(([id, q]) => [id, { queries: q.queries }]));
  stats.collectable = Object.keys(collect).length;
  return { stats, queries, collect };
}

async function main(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1];
  if (!a.out) throw new Error('usage: langfuse_queries.cjs --out queries.json [--runs a.json,b.json] [--cases file]');
  const repo = path.resolve(__dirname, '..', '..');
  const casesFile = a.cases ?? path.join(repo, 'eval/rag/datasets/rag-diverse-v1.jsonl');
  const runFiles = a.runs ? a.runs.split(',') : fs.readdirSync(path.join(repo, '.benchmarks')).filter((f) => /^diverse-e2e-.*\.json$/.test(f)).map((f) => path.join(repo, '.benchmarks', f));
  const { createLangfuseClient, loadSessionTraces } = require('../../scripts/ops/langfuse-rag-traces.cjs');
  const client = createLangfuseClient();
  const res = await extract({ casesFile, runFiles, loadSessionTraces: (ids) => loadSessionTraces(client, ids) });
  fs.writeFileSync(a.out, `${JSON.stringify({ generatedAt: new Date().toISOString(), stats: res.stats, queries: res.queries }, null, 2)}\n`);
  fs.writeFileSync(a.out.replace(/\.json$/, '') + '.collect.json', `${JSON.stringify(res.collect, null, 2)}\n`);
  console.log(JSON.stringify(res.stats, null, 2));
}

module.exports = { extract, planFromTraces, conversationsByCase };
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
