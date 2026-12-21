#!/usr/bin/env node
'use strict';
/**
 * Live collector for the retrieval ablation. Read-only against the index; needs RabbitMQ, so it runs inside
 * the content-service container exactly like eval/rag/diverse-live-eval.cjs (see README for the docker recipe).
 *
 *   search   one candidate pool per (dev question, scope): embeds the question, calls index.search_chunks with
 *            queryText + queryEmbedding, candidateLimit 100, limit 100 and includeBranchScores, so every
 *            configuration (vector only, keyword only, RRF k, convex weights) can be re-ranked offline from it.
 *            --query-source <json>  {caseId: query string | {queries: [..]}}: the strings production's router/planner sent to
 *                                   retrieval. A row listed there is searched (embedding, keyword text, rerank) with that string, the
 *                                   others with the question. The first query is used when there are several.
 *            --keyword-mode any_words  sends fusion.keywordQueryMode (OR of the words, ts_rank); default all_words changes nothing.
 *   rerank   scores the candidates analyze.py asks for (needed_rerank.json) with ai.rerank_texts, 12 at a time.
 *
 * Only the dev split is ever read (eval/lib/splits.cjs refuses held-out rows). Nothing is written to the index.
 * Output: eval/results/retrieval/<timestamp>/ (manifest.json, items/, rerank/, texts/ [untracked scratch]).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('../lib/run-harness.cjs');
const { selectSplit } = require('../lib/splits.cjs');
const sem = require('../rag/semantic-live-eval-lib.cjs');
const div = require('../rag/diverse-live-eval.cjs');
const runner = require('../rag/semantic-live-eval.cjs');

const GOAL = 'retrieval';
// The indexer raises candidateLimit to at least `limit`, so asking for less than RESULT_LIMIT changes nothing.
const POOL_PER_BRANCH = 100;
const RESULT_LIMIT = 100;
const RERANK_BATCH = 12;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) { args._.push(argv[i]); continue; }
    const [name, inline] = argv[i].slice(2).split('=', 2);
    const next = argv[i + 1];
    if (inline !== undefined) args[name] = inline;
    else if (next && !next.startsWith('--')) { args[name] = next; i += 1; } else args[name] = true;
  }
  return args;
}

/** What the analyzer needs from one search hit. `metadataRank` is the tag branch's rank. */
function toCandidate(hit) {
  return {
    id: hit.id, reelId: hit.reelId, startTime: hit.startTime ?? null, endTime: hit.endTime ?? null,
    vectorRank: hit.vectorRank ?? null, vectorDistance: hit.vectorDistance ?? null,
    keywordRank: hit.keywordRank ?? null, keywordScore: hit.keywordScore ?? null,
    tagRank: hit.metadataRank ?? null, tagScore: hit.tagScore ?? null,
  };
}

/** Refuses a pool whose keyword hits carry no score: the indexer in front of us does not return branch scores. */
function assertBranchScores(hits) {
  if (hits.some((h) => h.keywordRank != null && typeof h.keywordScore !== 'number')) {
    throw new Error('the index returned keyword ranks without keyword scores: the running indexer does not support includeBranchScores');
  }
}

function makeRpc(deps, { retries, retryDelay }, counters) {
  return async (client, pattern, data, ms) => {
    for (let attempt = 0; ; attempt += 1) {
      try { return await deps.firstValueFrom(client.send(pattern, data).pipe(deps.timeout(ms))); }
      catch (error) {
        if (attempt >= retries) throw error;
        counters.retried += 1;
        await sleep(retryDelay * (attempt + 1));
      }
    }
  };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

/** Query strings per case id from a --query-source file; a bad entry is an error, not a silent fallback to the question. */
function loadQuerySource(file) {
  if (!file) return { map: new Map(), sha256: null };
  const raw = fs.readFileSync(file);
  const obj = JSON.parse(raw.toString('utf8'));
  const map = new Map();
  for (const [id, v] of Object.entries(obj)) {
    const text = typeof v === 'string' ? v : Array.isArray(v?.queries) ? v.queries[0] : undefined;
    if (typeof text !== 'string' || !text.trim()) throw new Error(`query source: no usable query for ${id}`);
    map.set(id, text.trim());
  }
  return { map, sha256: crypto.createHash('sha256').update(raw).digest('hex') };
}

async function runSearch(args, deps = runner.rabbitDeps()) {
  const all = sem.parseJsonl(fs.readFileSync(args.cases, 'utf8'));
  // The held-out split is refused here, not just filtered: tuning and ablation use dev videos only. The final, frozen
  // evaluation (Goal 13B) passes --split heldout together with --final-heldout; both are recorded in the manifest.
  const split = String(args.split ?? 'dev');
  if (split !== 'dev' && split !== 'heldout') throw new Error('--split must be dev or heldout');
  const splitRows = selectSplit(all, split, { allowHeldout: split === 'heldout' && args['final-heldout'] === true });
  const rows = div.selectRows(splitRows, { split, verdict: 'answered', types: args.types, only: args.only, limit: args.limit });
  const mapRaw = fs.readFileSync(args['reel-map'], 'utf8');
  const map = JSON.parse(mapRaw);
  const bound = rows.filter((r) => div.resolveReelId(map, r.fixtureId));
  const unbound = [...new Set(rows.filter((r) => !div.resolveReelId(map, r.fixtureId)).map((r) => r.fixtureId))];
  if (!bound.length) throw new Error(`no ${split} row has an indexed reel`);
  const scopes = String(args.scopes ?? 'reel,mixed:4,whole').split(',');
  const keywordMode = String(args['keyword-mode'] ?? 'all_words');
  if (keywordMode !== 'all_words' && keywordMode !== 'any_words') throw new Error('--keyword-mode must be all_words or any_words');
  const querySource = loadQuerySource(args['query-source']);
  const queryFor = (row) => (querySource.map.has(row.id) ? { text: querySource.map.get(row.id), from: 'production' } : { text: row.question, from: 'question' });

  const planned = bound.flatMap((row) => scopes.map((scope) => ({ id: `${row.id}|${scope}`, row, scope })));
  const casesSha = crypto.createHash('sha256').update(fs.readFileSync(args.cases)).digest('hex');
  const run = harness.openRun({
    goal: GOAL,
    resumeDir: args.resume,
    resultsRoot: args['results-root'] ? path.resolve(args['results-root']) : undefined,
    git: args['git-commit'] ? { commit: String(args['git-commit']), branch: String(args['git-branch'] ?? 'unknown'), dirty: false } : undefined,
    flags: { stage: 'search', scopes, poolPerBranch: POOL_PER_BRANCH, resultLimit: RESULT_LIMIT, split, finalHeldout: split === 'heldout', verdict: 'answered',
      types: args.types ?? 'all', keywordQueryMode: keywordMode,
      querySource: args['query-source'] ? { sha256: querySource.sha256, rowsWithProductionQuery: bound.filter((r) => querySource.map.has(r.id)).length, rows: bound.length } : 'question',
      reelMapSha256: crypto.createHash('sha256').update(mapRaw).digest('hex'), unboundFixtures: unbound },
    models: { embedding: 'ai.generate_embedding RETRIEVAL_QUERY (model and version recorded on every item)', reranker: 'ai.rerank_texts (the RPC does not report a model id)' },
    prompts: {},
    dataset: { ...harness.describeDataset(args.cases, { version: String(args['dataset-version'] ?? 'rag-diverse-v1') }), sha256: casesSha },
  });

  const counters = { retried: 0 };
  const rpc = makeRpc(deps, { retries: Number(args.retries ?? 3), retryDelay: Number(args['retry-delay-ms'] ?? 2000) }, counters);
  const ai = deps.client('ai_queue');
  // INDEX_RABBITMQ_URL points index searches at a side indexer on its own broker; embeddings stay on RABBITMQ_URL.
  const index = deps.client('reel_index_query', process.env.INDEX_RABBITMQ_URL);
  await Promise.all([ai.connect(), index.connect()]);
  const embeddings = new Map();
  const delay = Number(args['delay-ms'] ?? 150);

  const stats = await run.runItems(planned, async ({ id, row, scope }) => {
    const query = queryFor(row);
    if (!embeddings.has(row.id)) {
      embeddings.set(row.id, (await rpc(ai, 'ai.generate_embedding', { text: query.text, taskType: 'RETRIEVAL_QUERY' }, 20000)).embedding);
    }
    const embedding = embeddings.get(row.id);
    const reelIds = div.scopeFor(scope, row, map);
    const hits = await rpc(index, 'index.search_chunks', {
      queryText: query.text, queryEmbedding: embedding.values,
      queryEmbeddingModel: embedding.model, queryEmbeddingVersion: embedding.version,
      limit: RESULT_LIMIT, candidateLimit: POOL_PER_BRANCH, includeBranchScores: true,
      // the index's retrieval override (the same object the ai-service builds from the flags); only for the non-default mode
      ...(keywordMode === 'any_words' ? { fusion: { fusionMode: 'rrf', rrfK: 60, convexWeights: { vector: 1, keyword: 1, tag: 1 }, keywordQueryMode: 'any_words' } } : {}),
      ...(reelIds ? { filters: { reelIds } } : {}),
    }, 20000);
    if (!Array.isArray(hits)) throw new Error('search returned a non-array');
    assertBranchScores(hits);
    writeJson(path.join(run.dir, 'texts', `${harness.itemKey(id)}.json`), {
      itemId: id, question: query.text, texts: Object.fromEntries(hits.map((h) => [h.id, runner.rerankText(h, null)])),
    });
    await sleep(delay);
    return {
      caseId: row.id, scope, fixtureId: row.fixtureId, type: row.type, datasetSplit: row.split, durationBand: row.stratum.durationBand,
      language: row.questionLanguage, crossLingual: Boolean(row.crossLingual), goldReelId: div.resolveReelId(map, row.fixtureId),
      gold: row.gold, question: row.question, queryText: query.text, queryFrom: query.from, keywordQueryMode: keywordMode, poolPerBranch: POOL_PER_BRANCH, resultLimit: RESULT_LIMIT,
      embedding: { model: embedding.model, version: embedding.version },
      indexVersions: [...new Set(hits.map((h) => h.indexVersion).filter(Boolean))].sort(),
      candidates: hits.map(toCandidate),
    };
  }, { idOf: (x) => x.id, onProgress: ({ finished, todo }) => process.stderr.write(`\r${finished}/${todo}`) });
  process.stderr.write('\n');
  await Promise.all([ai.close(), index.close()]);
  const finished = run.finish(planned.map((p) => p.id));
  return { dir: run.dir, ...finished, ...stats, retriedCalls: counters.retried, unbound };
}

async function runRerank(args, deps = runner.rabbitDeps()) {
  const dir = path.resolve(args.run);
  const needed = JSON.parse(fs.readFileSync(path.join(dir, args.needed ?? 'needed_rerank.json'), 'utf8'));
  const counters = { retried: 0 };
  const rpc = makeRpc(deps, { retries: Number(args.retries ?? 3), retryDelay: Number(args['retry-delay-ms'] ?? 2000) }, counters);
  const ai = deps.client('ai_queue');
  await ai.connect();
  let done = 0; let failed = 0; let scored = 0;
  const errors = [];
  for (const [itemId, ids] of Object.entries(needed)) {
    const key = harness.itemKey(itemId);
    const outFile = path.join(dir, 'rerank', `${key}.json`);
    const existing = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')).scores : {};
    const todo = ids.filter((id) => !(id in existing));
    if (!todo.length) { done += 1; continue; }
    try {
      const { question, texts } = JSON.parse(fs.readFileSync(path.join(dir, 'texts', `${key}.json`), 'utf8'));
      const scores = { ...existing };
      // Scores are per (question, text), so batching does not change them (a cross-encoder scores each pair alone).
      for (let i = 0; i < todo.length; i += RERANK_BATCH) {
        const batch = todo.slice(i, i + RERANK_BATCH);
        if (batch.some((id) => typeof texts[id] !== 'string')) throw new Error('candidate text missing from texts/');
        const res = await rpc(ai, 'ai.rerank_texts', { queryText: question, texts: batch.map((id) => texts[id]), budgetMs: 8000 }, 12000);
        if (!Array.isArray(res.scores) || res.scores.length !== batch.length) throw new Error('rerank returned the wrong number of scores');
        batch.forEach((id, k) => { scores[id] = res.scores[k]; scored += 1; });
        await sleep(Number(args['delay-ms'] ?? 100));
      }
      writeJson(outFile, { itemId, scores });
      done += 1;
    } catch (error) {
      failed += 1;
      errors.push({ itemId, error: String(error?.message ?? error).slice(0, 200) });
    }
  }
  await ai.close();
  if (errors.length) fs.appendFileSync(path.join(dir, 'rerank-errors.jsonl'), `${errors.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return { items: Object.keys(needed).length, done, failed, scored, retriedCalls: counters.retried };
}

async function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (cmd === 'search') {
    if (!args.cases || !args['reel-map']) throw new Error('usage: collect.cjs search --cases rag-diverse-v1.jsonl --reel-map diverse-reel-map.json [--scopes reel,mixed:4,whole] [--resume <dir>]');
    console.log(JSON.stringify(await runSearch(args), null, 2));
  } else if (cmd === 'rerank') {
    if (!args.run) throw new Error('usage: collect.cjs rerank --run <run dir> [--needed needed_rerank.json]');
    console.log(JSON.stringify(await runRerank(args), null, 2));
  } else {
    throw new Error('usage: collect.cjs search|rerank ...');
  }
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { runSearch, runRerank, toCandidate, assertBranchScores, parseArgs };
