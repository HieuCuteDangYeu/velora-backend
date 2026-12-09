#!/usr/bin/env node
'use strict';
/**
 * Scores `datasets/rag-semantic-live-v1.jsonl` against the LIVE reel index.
 * Read-only: it embeds the question, calls `index.search_chunks`, optionally
 * reranks the top texts with `ai.rerank_texts`, and writes only the result file.
 *
 * `run` needs RabbitMQ and @nestjs/microservices, so run it inside the
 * content-service container (same recipe as recommendation-rerank-benchmark.cjs):
 *
 *   docker cp eval/rag/semantic-live-eval.cjs eval/rag/semantic-live-eval-lib.cjs \
 *     eval/rag/datasets/rag-semantic-live-v1.jsonl <content-service>:/usr/src/app/
 *   docker exec <content-service> node semantic-live-eval.cjs run \
 *     --cases rag-semantic-live-v1.jsonl --out /tmp/run-a.json [--split heldout] [--limit 50] [--rerank-top 12] [--search-limit 30] [--scopes scopes.json] [--rerank-format production --titles titles.json]
 *   docker cp <content-service>:/tmp/run-a.json .benchmarks/semantic-live-run-a.json
 *   docker exec -u root <content-service> rm /usr/src/app/semantic-live-eval*.cjs \
 *     /usr/src/app/rag-semantic-live-v1.jsonl /tmp/run-a.json
 *
 * `compare` is pure and runs anywhere:
 *
 *   node eval/rag/semantic-live-eval.cjs compare .benchmarks/run-a.json .benchmarks/run-b.json [--stage rerank]
 *
 * Choices that keep the score honest:
 *  - Only REVIEWED cases count by default (`--include-candidates` for a smoke run).
 *  - A case whose embedding, search or rerank call fails is `unavailable` and
 *    left out of the means; the denominator is reported, never scored as a miss.
 *  - The query is the question text as typed and the search covers the whole
 *    index. Production differs in two ways: an LLM planner may rewrite the
 *    query or split it into up to 3 (its prompt rewrites only conversational or
 *    ambiguous messages, so standalone questions are mostly kept as typed), and
 *    chat retrieval is scoped to the reels shared in the conversation. The
 *    planner also picks its own limits (search 1-20, default 8; rerank 1-10).
 *    Use the set to compare two builds, not to quote an absolute score.
 *  - `--scopes` (see scripts/ops/build-semantic-live-scopes.cjs) restricts each
 *    search to a per-case set of reels, which models a conversation that shared
 *    those reels; without it the whole index is searched.
 *  - Calls are sequential: the TEI reranker admits one request at a time and
 *    shares capacity with live chat. Run off-peak.
 *  - Never tune on the `heldout` or `fresh` splits; report them separately.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const lib = require('./semantic-live-eval-lib.cjs');

const DEFAULT_SEARCH_LIMIT = 30;
// Matches AI_RAG_NEURAL_RERANK_CANDIDATE_LIMIT in production.
const DEFAULT_RERANK_TOP = 12;
const RERANK_RPC_MAX_ITEMS = 50;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) {
      args._.push(argv[i]);
      continue;
    }
    const [name, inline] = argv[i].slice(2).split('=', 2);
    const next = argv[i + 1];
    if (inline !== undefined) args[name] = inline;
    else if (next && !next.startsWith('--')) {
      args[name] = next;
      i += 1;
    } else args[name] = true;
  }
  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function selectCases(rows, args) {
  const errors = lib.validateDataset(rows);
  if (errors.length)
    throw new Error(`invalid dataset:\n${errors.slice(0, 10).join('\n')}`);
  const statuses = new Set(
    args['include-candidates'] ? ['REVIEWED', 'CANDIDATE'] : ['REVIEWED'],
  );
  let cases = rows.filter((r) => statuses.has(r.status));
  if (args.split && args.split !== 'all')
    cases = cases.filter((r) => r.split === args.split);
  if (args.limit) cases = cases.slice(0, Number(args.limit));
  return cases;
}

function rabbitDeps() {
  const { ClientProxyFactory, Transport } = require('@nestjs/microservices');
  const { firstValueFrom, timeout } = require('rxjs');
  if (!process.env.RABBITMQ_URL)
    throw new Error(
      'RABBITMQ_URL is not set; run inside the content-service container',
    );
  return {
    firstValueFrom,
    timeout,
    client: (queue, url = process.env.RABBITMQ_URL) =>
      ClientProxyFactory.create({
        transport: Transport.RMQ,
        options: {
          urls: [url],
          queue,
          queueOptions: { durable: true },
        },
      }),
  };
}

// ai.rerank_texts refuses a text over 4000 characters (RERANK_TEXTS_MAX_TEXT_LENGTH).
// The reranker truncates to about 512 tokens anyway, so this never changes what it sees.
const RERANK_TEXT_MAX_CHARS = 4000;

function rerankText(hit, titles) {
  const evidence = String(hit.evidenceText ?? hit.text);
  if (!titles) return evidence.slice(0, 1500);
  const reelId = /^reel:([^:]+):chunk:/u.exec(hit.id)?.[1];
  const title = titles[reelId] ?? '';
  const room = RERANK_TEXT_MAX_CHARS - (title ? title.length + 1 : 0);
  return [evidence.slice(0, room), title].filter(Boolean).join('\n');
}

async function run(args, deps = rabbitDeps()) {
  const ai = deps.client('ai_queue');
  const index = deps.client('reel_index_query');
  await Promise.all([ai.connect(), index.connect()]);
  // The shared reranker answers 429 when chat traffic overlaps and the broker
  // sometimes drops a call, so a failed call is retried a few times with a
  // growing pause. A call that keeps failing still makes the case unavailable.
  const retries = Number(args.retries ?? 3);
  const retryDelay = Number(args['retry-delay-ms'] ?? 2000);
  let retriedCalls = 0;
  const rpc = async (c, pattern, data, ms) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await deps.firstValueFrom(
          c.send(pattern, data).pipe(deps.timeout(ms)),
        );
      } catch (error) {
        if (attempt >= retries) throw error;
        retriedCalls += 1;
        await sleep(retryDelay * (attempt + 1));
      }
    }
  };

  const searchLimit = Number(args['search-limit'] ?? DEFAULT_SEARCH_LIMIT);
  const rerankTop = Number(args['rerank-top'] ?? DEFAULT_RERANK_TOP);
  if (!Number.isInteger(searchLimit) || searchLimit < 1)
    throw new Error('--search-limit must be a positive integer');
  if (
    !Number.isInteger(rerankTop) ||
    rerankTop < 2 ||
    rerankTop > Math.min(searchLimit, RERANK_RPC_MAX_ITEMS)
  )
    throw new Error(
      `--rerank-top must be an integer from 2 to min(search-limit, ${RERANK_RPC_MAX_ITEMS})`,
    );

  const raw = fs.readFileSync(args.cases, 'utf8');
  const cases = selectCases(lib.parseJsonl(raw), args);
  if (!cases.length)
    throw new Error(
      'no cases selected (REVIEWED only unless --include-candidates)',
    );
  // --scopes <file.json>: {caseId: [reelId, ...]} restricts each search to the
  // reels "shared in the conversation", like chat retrieval does.
  // --rerank-format production: send the reranker what chat sends it
  // (TeiRerankerAdapter.context): the evidence text, a newline and the reel
  // title. Titles come from --titles <file.json> ({reelId: title}); the service
  // truncates by tokens exactly as in chat. Default keeps the old evidence-only text.
  const productionFormat = args['rerank-format'] === 'production';
  let titles = null;
  if (productionFormat) {
    if (!args.titles)
      throw new Error('--rerank-format production needs --titles');
    titles = JSON.parse(fs.readFileSync(args.titles, 'utf8'));
  }
  let scopes = null;
  let scopesSha256 = null;
  if (args.scopes) {
    const rawScopes = fs.readFileSync(args.scopes, 'utf8');
    scopes = JSON.parse(rawScopes);
    scopesSha256 = crypto.createHash('sha256').update(rawScopes).digest('hex');
    const missing = cases.filter(
      (c) => !Array.isArray(scopes[c.id]) || !scopes[c.id].length,
    );
    if (missing.length)
      throw new Error(`--scopes has no reels for ${missing.length} case(s)`);
  }

  const meta = {
    datasetVersion: lib.DATASET_VERSION,
    casesSha256: crypto.createHash('sha256').update(raw).digest('hex'),
    selection: {
      split: args.split ?? 'all',
      includeCandidates: Boolean(args['include-candidates']),
      limit: args.limit ?? null,
    },
    startedAt: new Date().toISOString(),
    indexVersions: new Set(),
    embedding: null,
    searchLimit,
    rerankTop,
    scopesSha256,
    rerankFormat: productionFormat ? 'production' : 'evidence-only',
  };
  const delay = Number(args['delay-ms'] ?? 150);
  const perCase = [];

  for (const [i, c] of cases.entries()) {
    const grades = new Map(c.relevant.map((r) => [r.evidenceId, r.grade]));
    const entry = {
      id: c.id,
      split: c.split,
      tags: [...c.tags, c.language, c.source],
      seriesId: c.seriesId,
    };
    try {
      const { embedding } = await rpc(
        ai,
        'ai.generate_embedding',
        { text: c.question, taskType: 'RETRIEVAL_QUERY' },
        20000,
      );
      meta.embedding = {
        model: embedding.model,
        version: embedding.version,
        dimensions: embedding.dimensions,
      };
      const hits = await rpc(
        index,
        'index.search_chunks',
        {
          queryText: c.question,
          queryEmbedding: embedding.values,
          queryEmbeddingModel: embedding.model,
          queryEmbeddingVersion: embedding.version,
          limit: searchLimit,
          candidateLimit: 200,
          ...(scopes ? { filters: { reelIds: scopes[c.id] } } : {}),
        },
        15000,
      );
      if (!Array.isArray(hits)) throw new Error('search returned a non-array');
      hits.forEach(
        (h) => h.indexVersion && meta.indexVersions.add(h.indexVersion),
      );
      const retrieval = hits.map((h) => h.id);
      // Per-hit signals, kept so fusion and score-floor variants can be
      // replayed offline without another run. `rerankScore` is only present for
      // the first `rerankTop` hits (the ones sent to the reranker).
      entry.hits = hits.map((h) => ({
        id: h.id,
        rrfScore: h.rrfScore ?? null,
        vectorDistance: h.vectorDistance ?? null,
        vectorRank: h.vectorRank ?? null,
        keywordRank: h.keywordRank ?? null,
      }));
      entry.retrieval = {
        ranked: retrieval,
        ...lib.caseMetrics(retrieval, grades, { cutoff: searchLimit }),
      };

      if (!args['no-rerank'] && hits.length > 1) {
        const top = hits.slice(0, rerankTop);
        const { scores } = await rpc(
          ai,
          'ai.rerank_texts',
          {
            queryText: c.question,
            texts: top.map((h) => rerankText(h, titles)),
            budgetMs: 8000,
          },
          12000,
        );
        if (!Array.isArray(scores) || scores.length !== top.length)
          throw new Error('rerank returned the wrong number of scores');
        scores.forEach((score, k) => {
          entry.hits[k].rerankScore = score;
        });
        const reranked = top
          .map((h, k) => ({ id: h.id, s: scores[k] }))
          .sort((a, b) => b.s - a.s)
          .map((x) => x.id)
          .concat(hits.slice(rerankTop).map((h) => h.id));
        entry.rerank = {
          ranked: reranked,
          ...lib.caseMetrics(reranked, grades, { cutoff: searchLimit }),
        };
      }
    } catch (error) {
      entry.unavailable = String(error?.message ?? error).slice(0, 200);
    }
    perCase.push(entry);
    process.stderr.write(`\r${i + 1}/${cases.length}`);
    if (delay) await sleep(delay);
  }
  process.stderr.write('\n');
  await Promise.all([ai.close(), index.close()]);

  const result = buildResult(
    {
      ...meta,
      indexVersions: [...meta.indexVersions].sort(),
      retriedCalls,
      finishedAt: new Date().toISOString(),
    },
    perCase,
  );
  fs.writeFileSync(args.out, JSON.stringify(result, null, 2));
  printSummary(result);
  return result;
}

function buildResult(meta, perCase) {
  const stages = {};
  for (const stage of ['retrieval', 'rerank']) {
    const scored = perCase
      .filter((c) => c[stage])
      .map((c) => ({ ...c[stage], tags: c.tags, split: c.split }));
    if (!scored.length) continue;
    stages[stage] = {
      overall: lib.summarize(scored),
      bySplit: lib.summarizeBy(scored, (c) => c.split),
      byTag: lib.summarizeBy(scored, (c) => c.tags),
    };
  }
  return {
    meta,
    cases: perCase.length,
    unavailable: perCase.filter((c) => c.unavailable).length,
    stages,
    perCase,
  };
}

function printSummary(result) {
  console.log(
    JSON.stringify({
      cases: result.cases,
      unavailable: result.unavailable,
      indexVersions: result.meta.indexVersions,
    }),
  );
  for (const [stage, s] of Object.entries(result.stages))
    console.log(stage, JSON.stringify(s.overall));
}

function compareRuns(a, b, stage = 'rerank') {
  const warnings = [];
  if (
    JSON.stringify(a.meta.indexVersions) !==
    JSON.stringify(b.meta.indexVersions)
  )
    warnings.push(
      `index versions differ: ${a.meta.indexVersions} vs ${b.meta.indexVersions} (a reindex changes scores on its own)`,
    );
  if (a.meta.casesSha256 !== b.meta.casesSha256)
    warnings.push('case files differ; only shared cases are compared');
  const bById = new Map(
    b.perCase.filter((c) => c[stage]).map((c) => [c.id, c]),
  );
  const shared = a.perCase.filter((c) => c[stage] && bById.has(c.id));
  if (shared.length < 2)
    throw new Error(`fewer than 2 shared scored cases for stage ${stage}`);
  if (shared.length < 150)
    warnings.push(
      `only ${shared.length} shared cases: differences under ~0.05 are noise at this size`,
    );
  const metrics = {};
  for (const metric of ['rr', 'recall1', 'recall5', 'ndcg10']) {
    const x = shared.map((c) => c[stage][metric]);
    const y = shared.map((c) => bById.get(c.id)[stage][metric]);
    metrics[metric] = {
      a: Number(lib.summarize(shared.map((c) => c[stage]))[metric]),
      ...lib.pairedBootstrap(x, y),
    };
  }
  return { stage, sharedCases: shared.length, warnings, metrics };
}

function compare(args) {
  const [aFile, bFile] = args._.slice(1);
  if (!aFile || !bFile)
    throw new Error(
      'usage: compare <run-a.json> <run-b.json> [--stage retrieval|rerank]',
    );
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  console.log(
    JSON.stringify(
      compareRuns(read(aFile), read(bFile), args.stage ?? 'rerank'),
      null,
      2,
    ),
  );
}

module.exports = { buildResult, compareRuns, rabbitDeps, rerankText, run, selectCases };

if (require.main === module)
  (async () => {
    const args = parseArgs(process.argv.slice(2));
    if (args._[0] === 'run') {
      if (!args.cases || !args.out)
        throw new Error(
          'usage: run --cases <file.jsonl> --out <result.json> [--split dev|heldout|fresh|all] [--limit N] [--no-rerank] [--include-candidates]',
        );
      return await run(args);
    }
    if (args._[0] === 'compare') return compare(args);
    throw new Error('usage: semantic-live-eval.cjs run|compare ...');
  })().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
