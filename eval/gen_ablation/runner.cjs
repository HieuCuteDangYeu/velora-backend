#!/usr/bin/env node
'use strict';
/**
 * Generation ablation on the 160 held-out cases: the real LangGraph answer workflow (production prompts, production model ids,
 * hosted Llama 3.3 70B for ANSWER) replayed on the frozen fixtures, once per configuration, one request at a time.
 *   node eval/gen_ablation/runner.cjs generate --env-file <copy of the homelab .env> [--configs full,naive_rag] [--limit N]
 *        [--types content,abstention|answer-models|<answer types>] [--env-overrides '<json of non-secret AI_* settings for this run only>'] [--label <name>]
 *        [--goal <folder under eval/results, default gen_ablation>] [--resume <run dir>] [--retry-failed] [--deadline <ISO time>] [--timeout-ms 420000] [--langfuse-env <file>]
 * Retrieval is the fixture replay of scripts/ops/rag-coverage-fixture.cjs (lexical ranking; embeddings and the reranker service are
 * stubbed), so `no_reranker` cannot differ from `full` here; the report says so. Failed and timed-out items are saved as such.
 */
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const L = require('./lib.cjs');
const { CONFIGS, NOT_RUN } = require('./configs.cjs');

const RETRIES = 2;

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) { a._.push(argv[i]); continue; }
    const n = argv[i + 1];
    if (n && !n.startsWith('--')) { a[argv[i].slice(2)] = n; i += 1; } else a[argv[i].slice(2)] = true;
  }
  return a;
}

const tracePick = (trace = {}, output = {}) => {
  const d = trace.workflowMetrics?.diagnostics ?? {};
  return {
    latencyMs: trace.latencyMs ?? null, nodeTimings: trace.nodeTimings ?? {}, langfuseTraceId: d.langfuseTraceId ?? null,
    intent: trace.intent ?? d.routeDecision?.intent ?? null, needsRetrieval: trace.needsRetrieval ?? null,
    verifierPassed: trace.verifierPassed ?? null, finalizationMode: d.finalization?.finalizationMode ?? null,
    recommendedAction: d.contextSufficiency?.recommendedAction ?? null, finalFailureSource: d.finalFailureSource ?? null,
    retrievedChunkIds: trace.retrievedChunkIds ?? [], rerankedChunkIds: trace.rerankedChunkIds ?? [],
    skippedNodes: output.experiment?.skippedNodes ?? null, nonDefaultFlags: output.experiment?.nonDefaultFlags ?? null,
  };
};

function expectationProblem(cfg, picked) {
  if (cfg.name === 'full') return picked.skippedNodes?.length ? `full skipped ${picked.skippedNodes.join(',')}` : null;
  const skipped = picked.skippedNodes ?? [];
  if (cfg.expectSkipped === null) return null; // checked by the report from the flags actually recorded
  // A step the turn never reached (a refusal or a no-retrieval route ends before it) has nothing to skip: `full` does not run it
  // either, so the answer is the same by construction. That is recorded as `flagReached: false`, not treated as a failed flag.
  const reached = (n) => Object.prototype.hasOwnProperty.call(picked.nodeTimings ?? {}, n);
  const missing = cfg.expectSkipped.filter((n) => !skipped.includes(n) && reached(n));
  return missing.length ? `${cfg.name}: the workflow did not skip ${missing.join(',')} (skipped: ${skipped.join(',') || 'none'})` : null;
}

async function generate(args) {
  if (!args['env-file']) throw new Error('--env-file <copy of the homelab .env> is required');
  L.assertCleanAndFrozen();
  const build = L.ensureBuild();
  const lf = args['langfuse-env'] ? L.parseEnvFile(args['langfuse-env']) : null;
  const langfuse = lf ? { baseUrl: args['langfuse-base-url'] ?? 'http://127.0.0.1:13000', publicKey: lf.LANGFUSE_PUBLIC_KEY, secretKey: lf.LANGFUSE_SECRET_KEY } : null;
  const overrides = args['env-overrides'] ? JSON.parse(String(args['env-overrides'])) : {};
  const { env, description } = L.buildWorkerEnv({ envFile: path.resolve(args['env-file']), langfuse, overrides });
  const { DEFAULT_RAG_EXPERIMENT_FLAGS: DEFAULTS } = require(path.join(L.BUILD_DIR, 'libs/common/src/ai/rag-experiment-flags.js'));
  const wanted = args.configs ? String(args.configs).split(',') : CONFIGS.map((c) => c.name);
  for (const w of wanted) if (!CONFIGS.some((c) => c.name === w)) throw new Error(NOT_RUN[w] ? `${w} is not run: ${NOT_RUN[w]}` : `unknown config ${w}`);
  const configs = CONFIGS.filter((c) => wanted.includes(c.name)); // run order stays the order of CONFIGS
  let cases = L.selectCases(L.loadHeldOut(), args.types);
  if (args.limit) cases = cases.slice(0, Number(args.limit));
  const timeoutMs = Number(args['timeout-ms'] ?? 420_000);
  const deadline = args.deadline ? new Date(String(args.deadline)) : null;
  const dsFile = path.join(L.DATASET_DIR, 'held_out.json');
  const run = harness.openRun({
    goal: args.goal ?? 'gen_ablation', resumeDir: args.resume,
    flags: { judge: 'judge-v2.4 (scored separately)', configs: Object.fromEntries(configs.map((c) => [c.name, c.overrides])), defaults: DEFAULTS, retries: RETRIES, timeoutMs, path: 'fixture replay, real workflow and models',
      cases: cases.length, caseTypes: args.types ?? 'all', envOverrides: overrides, label: args.label ?? null, notRun: NOT_RUN, freezeTag: 'paper-freeze-20261209', langfuse: Boolean(langfuse) },
    models: { ...description.roleModels, hostedAnswer: description.hostedAnswerModel, ollamaHost: description.ollamaHost },
    prompts: { aiServiceBuild: build.fingerprint, productionSettingsSha256: harness.sha256(JSON.stringify(description.settings)).slice(0, 16) },
    dataset: { ...harness.describeDataset(dsFile, { version: process.env.GEN_DATASET_DIR ? 'goal13a-answer-v3' : 'v8-held-out' }), sha256: harness.sha256(fs.readFileSync(dsFile) + fs.readFileSync(path.join(L.DATASET_DIR, 'held_out-fixtures.json'))) },
  });
  fs.writeFileSync(path.join(run.dir, 'production-settings.json'), `${JSON.stringify(description, null, 2)}\n`, { mode: 0o600 });
  if (args['retry-failed']) {
    // failed and timed-out items are set aside (kept under retried/) and run again; ok items are never touched
    const retried = path.join(run.dir, 'retried');
    fs.mkdirSync(retried, { recursive: true });
    for (const f of fs.readdirSync(path.join(run.dir, 'items'))) {
      const file = path.join(run.dir, 'items', f);
      if (JSON.parse(fs.readFileSync(file, 'utf8')).result.status !== 'ok') fs.renameSync(file, path.join(retried, f));
    }
  }
  const client = new L.WorkerClient({ env, logFile: path.join(run.dir, 'worker.log') });
  const planned = configs.flatMap((cfg) => cases.map((c) => ({ id: `${cfg.name}|${c.id}`, cfg, c })));
  const skippedConfigs = new Set();
  let stoppedAt = null;
  let fatalError = null;

  const attempt = async (cfg, c, flags, n) => {
    const t0 = Date.now();
    try {
      const res = await client.request({ row: c.row, fixture: c.fixture, experimentFlags: flags, runKey: `${cfg.name}#${n}` }, timeoutMs);
      if (res.error) return { ok: false, kind: 'workflow_error', error: res.error, wallMs: Date.now() - t0 };
      return { ok: true, res, wallMs: Date.now() - t0 };
    } catch (e) { if (e.fatal) { fatalError = e; throw e; } return { ok: false, kind: e.timeout ? 'timeout' : e.crashed ? 'crash' : 'error', error: { message: e.message }, wallMs: Date.now() - t0 }; }
  };

  await run.runItems(planned, async ({ cfg, c }) => {
    if (fatalError) throw fatalError; // a worker that cannot start is not a failed item: stop and say so
    if (deadline && Date.now() > deadline.getTime()) { stoppedAt ??= new Date().toISOString(); skippedConfigs.add(cfg.name); throw new Error('deadline reached; item not run'); }
    const flags = { ...DEFAULTS, ...cfg.overrides, CONVEX_WEIGHTS: { ...DEFAULTS.CONVEX_WEIGHTS } };
    const attempts = [];
    for (let n = 1; n <= RETRIES + 1; n += 1) {
      const r = await attempt(cfg, c, flags, n);
      attempts.push({ n, kind: r.ok ? 'ok' : r.kind, wallMs: r.wallMs, error: r.ok ? undefined : r.error });
      if (r.ok) {
        const picked = tracePick(r.res.trace, r.res.output);
        const problem = expectationProblem(cfg, picked);
        if (problem) return { config: cfg.name, caseId: c.id, status: 'failed', reason: `flag not applied: ${problem}`, attempts, answerType: c.answerType, bucket: c.bucket };
        const flagReached = cfg.expectSkipped === null || cfg.expectSkipped.length === 0 ? null : cfg.expectSkipped.some((n) => (picked.skippedNodes ?? []).includes(n));
        return { config: cfg.name, caseId: c.id, status: 'ok', flagReached, answer: String(r.res.output?.answer ?? ''), citations: r.res.output?.citations ?? [], trace: picked,
          hostedCalls: r.res.hostedCalls ?? [], hostedFallbacks: r.res.hostedFallbacks ?? [], attempts, wallMs: r.wallMs, answerType: c.answerType, bucket: c.bucket };
      }
      if (r.kind !== 'timeout' && r.kind !== 'crash' && n >= 2) break; // a workflow error is retried once; timeouts and crashes twice
    }
    const last = attempts[attempts.length - 1];
    return { config: cfg.name, caseId: c.id, status: last.kind === 'timeout' ? 'timeout' : 'failed', reason: last.error, attempts, answerType: c.answerType, bucket: c.bucket };
  }, { onProgress: ({ finished, todo, id }) => process.stderr.write(`\r${finished}/${todo} ${id.slice(0, 60)}   `) });
  process.stderr.write('\n');
  await client.stop();

  if (fatalError) { run.finish(planned.map((p) => p.id), { failed: true }); throw new Error(`${fatalError.message} (nothing was recorded as an item for it)`); }
  const fin = run.finish(planned.map((p) => p.id));
  const items = run.readItems().map((x) => x.result);
  const byConfig = Object.fromEntries(configs.map((cfg) => {
    const mine = items.filter((i) => i.config === cfg.name);
    return [cfg.name, { planned: cases.length, saved: mine.length, ok: mine.filter((i) => i.status === 'ok').length, failed: mine.filter((i) => i.status === 'failed').length, timeout: mine.filter((i) => i.status === 'timeout').length,
      notRun: cases.length - mine.length }];
  }));
  const failures = items.filter((i) => i.status !== 'ok').map((i) => ({ config: i.config, caseId: i.caseId, status: i.status, reason: i.reason, attempts: i.attempts.map((a) => a.kind) }));
  const summary = { status: fin.status, stoppedAt, skippedBecauseTimeRanOut: [...skippedConfigs], byConfig, failures, notRun: NOT_RUN };
  fs.writeFileSync(path.join(run.dir, 'generation-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ dir: path.relative(harness.REPO_ROOT, run.dir), ...summary, failures: failures.length }, null, 2));
  return { dir: run.dir, summary };
}

async function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (cmd === 'generate') return generate(args);
  throw new Error('usage: runner.cjs generate --env-file <file> [--configs a,b] [--limit N] [--resume dir] [--deadline ISO] [--langfuse-env file]');
}
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { tracePick, expectationProblem, parseArgs };
