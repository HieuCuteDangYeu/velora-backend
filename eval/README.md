# Paper experiments: shared harness

Provider-free building blocks for the streaming / advanced-RAG paper. Existing benchmark runners and datasets stay in
`eval/rag/` and `scripts/ops/`; new experiments import `eval/lib/` so every run meets the same rules.

| Rule | Where it is enforced |
|---|---|
| Outputs under `eval/results/<goal>/<timestamp>/` | `openRun({ goal })` |
| `manifest.json` (git commit + dirty flag, flags, models, prompt hashes, dataset sha256, start/end, status) written before the first item and finished after the last | `openRun`, `run.finish` |
| Resumable per item; failures are logged to `errors.jsonl` and retried, never cached | `run.runItems` |
| Resuming with a different flag, model, prompt or dataset is refused | `openRun({ resumeDir })` |
| A run with missing items is `partial`, never `complete` | `run.finish(expectedIds)` |
| Held-out rows are not selectable without `allowHeldout`; one video may not sit in both splits | `eval/lib/splits.cjs` |

## Use

```js
const h = require('./eval/lib/run-harness.cjs');
const { selectSplit, assertVideoLevelSplit } = require('./eval/lib/splits.cjs');

const file = 'eval/rag/datasets/rag-diverse-v1.jsonl';
const rows = require('node:fs').readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
assertVideoLevelSplit(rows);
const dev = selectSplit(rows, 'dev'); // heldout throws unless { allowHeldout: true } (final run only)

const run = h.openRun({
  goal: 'my-experiment',
  resumeDir: process.env.RESUME_DIR,            // omit for a new run
  flags: { rerank: true },                      // every switch the run depends on
  models: { answer: 'gemma4:e2b-it-qat' },      // ids/versions actually used, read from the live service
  prompts: h.hashFiles(['apps/ai-service/src/infrastructure/adapters/chat-prompt-builder.adapter.ts']),
  dataset: h.describeDataset(file, { version: 'rag-diverse-v1' }),
});
await run.runItems(dev, async (row) => ({ /* one item's result */ }));
console.log(run.finish(dev.map((r) => r.id)));  // complete | partial | failed
```

Check a finished run: `node eval/lib/check-run.cjs eval/results/<goal>/<timestamp>`

Tests: `node --test eval/lib/`

## Component flags (testing with parts switched off)

Every step of the assistant can be switched off without a code change. All flags default to today's behaviour; with none set, the graph, the SQL sent to the index and the trace are the same as before.

| Flag | Default | Off means |
|---|---|---|
| `USE_RERANKER` | true | no cross-encoder call; the first `rerankLimit` chunks in retrieval order are kept |
| `USE_SUFFICIENCY_CHECK` | true | no sufficiency node; the router treats the missing verdict as "enough" |
| `USE_VERIFIER` | true | no verifier call; the draft passes (`providerStatus NOT_CALLED`) |
| `USE_EVIDENCE_GUARDRAIL` | true | evidence is not screened before the prompt |
| `USE_SECTION_SUMMARIES` | true | direct chunk search only. Turning it **on** does not enable the hierarchy; that still needs `RAG_HIERARCHICAL_RETRIEVAL_ENABLED` and its promotion approval |
| `USE_KEYWORD_BRANCH` / `USE_TAG_BRANCH` / `USE_VECTOR_BRANCH` | true | that branch is left out of the hybrid query (at least one must stay on) |
| `USE_FRAME_EVIDENCE` | true | no VISUAL evidence: scenes are not searched, any returned are dropped (reel METADATA evidence stays) |
| `KEYWORD_QUERY_MODE` | `all_words` | `any_words`: the keyword branch ORs the query's words and ranks by `ts_rank`, instead of requiring every word (`websearch_to_tsquery`, ranked by `ts_rank_cd`). Evaluation only; the default is unchanged |
| `FUSION_MODE` | `rrf` | `convex`: min-max normalised branch scores combined with `CONVEX_WEIGHTS` |
| `RRF_K` | 60 | the RRF constant (1 to 1000) |
| `CONVEX_WEIGHTS` | `{vector:0.6,keyword:0.3,tag:0.1}` | JSON, normalised to sum 1 |
| `NAIVE_RAG` | false | fixed route, dense top-`NAIVE_TOP_K` (default 8), draft, citations, final answer. No router, planner, rerank, sufficiency, verifier, evidence screening or repair loops |

**By environment** (whole service): set the names above, for example `USE_VERIFIER=false`.

**Per request** (one running service, several configs): add `experimentFlags` to the `ai.stream_question` message, sent straight to the ai-service queue:

```json
{ "message": "...", "userId": "...", "conversationId": "...", "experimentFlags": { "USE_VERIFIER": false, "FUSION_MODE": "convex" } }
```

The service honours it only when started with `AI_EVAL_OVERRIDES_ENABLED=true` (default false, so production ignores it). A malformed set (unknown name, wrong type, all retrieval branches off) is refused with a 400 rather than run under another configuration. When honoured, the response carries `experiment: { nonDefaultFlags, skippedNodes, langfuseTraceId }`. **If you sent flags and the response has no `experiment` block, the gate is closed and the answer is the default configuration; discard it.**

**In Langfuse:** the trace is tagged `experiment` and `flag:NAME=value`, and a skipped step shows as a span with `skipped: true, skippedBy: "USE_X=false"` (the reranker, which still slices, is marked on its normal span). Search by the `experiment` tag. The trace goes to whichever Langfuse the service points at; do not point a test at the production one.

Tests: `npx jest libs/common/src/ai apps/ai-service/src/infrastructure/adapters/langgraph-rag-chat-workflow.component-flags.spec.ts apps/ai-service/src/infrastructure/adapters/deterministic-retrieval-engine.adapter.spec.ts apps/reel-indexing-service/src/infrastructure/repositories`

## Statistics

`eval/stats/velora_stats.py` (stdlib only): `paired_bootstrap_ci` (10,000 resamples, seed 20261207, optional cluster resampling by video), `paired_permutation_test`, `mcnemar_test`, `holm_correction`, `wilson_interval`, `format_ci` (`0.864 [0.84, 0.88]`). Tests: `cd eval/stats && python3 -m unittest`.

## Freeze

`node eval/freeze.cjs --dry-run` shows what would be recorded; `node eval/freeze.cjs` (clean tracked tree) creates the tag `paper-freeze-<date>` and writes `eval/FROZEN.md` with prompt-file hashes, judge model and dataset hashes. `node eval/freeze.cjs --check` fails if a frozen prompt changed. Run it last, after the final prompt-affecting edit.
