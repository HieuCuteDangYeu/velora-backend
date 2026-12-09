# retrieval_ablation: which retrieval parts matter

First live run: 2026-12-08, `eval/results/retrieval/20261207T191510Z/` (read `NOTES.md` there first). Goal 2b (production planner queries, and `KEYWORD_QUERY_MODE=any_words`): `eval/results/retrieval/20261209T091937Z/NOTES.md`. Extra collector options: `--query-source <json>` and `--keyword-mode any_words`; `langfuse_queries.cjs` extracts the planner queries from Langfuse.

## What is compared

Each configuration is a re-ranking of one candidate pool per (question, scope), so all of them see identical candidates.

| Config | Meaning |
|---|---|
| `full` | RRF k=60 over vector + keyword (+ tag), then the reranker on the top 12 (the production path the existing benchmark measures) |
| `vector_only`, `keyword_only` | one branch only (keyword = Postgres `tsvector` `ts_rank_cd`) |
| `no_tag_branch`, `no_keyword_branch` | that branch left out |
| `no_reranker` | full, without the reranker |
| `no_section_summaries` | identical to `full` by construction: production runs with section summaries off. Reported, flagged, not tested |
| `rrf_k10`, `rrf_k100` | other RRF constants |
| `convex_tuned` | per-query min-max of each branch's score, weights summing to 1, chosen by grid search (step 0.1, 66 triples) on dev videos only |

Scopes: `reel` (the gold reel only), `mixed:4` (gold reel plus 4 others), `whole` (whole index). Same definitions as `eval/rag/diverse-live-eval.cjs`.

Metrics (`ablation.py`): MRR, Recall@1, Recall@5, nDCG@10, lenient hit anywhere in the top 30 (`hit30`). Relevance everywhere is the existing
lenient hit: right reel and overlap >= min(5 s, 30% of the gold interval). nDCG@10's ideal ranking uses the relevant candidates in the pool.
Temporal grounding of the top-1 result: IoU with the gold interval (0 for another reel), Recall@1 at IoU >= 0.3 / 0.5 / 0.7, mean IoU, by length bucket (<10, 10-60, 60-120 min).

Statistics: cluster bootstrap over videos (10,000 resamples, fixed seed) for every interval. Every config vs `full`: McNemar on Recall@5 hits and a
paired sign-flip permutation test on reciprocal rank, Holm-corrected within each (population, scope, test) family. A difference counts as
significant only when the Holm-adjusted p < 0.05 **and** the cluster-bootstrap interval of the difference excludes 0.

## Where this differs from the request (read before trusting a number)

- **Not the 168-question file.** That version of `rag-diverse-v1.jsonl` (27 videos) is not in the repository; the file now has 414 rows over 35 videos and the saved runs record only ids. This uses the current dev split filtered to `REVIEWED` + verdict `answered` (242 rows, 22 videos). Held-out rows are never read (`selectSplit` refuses them).
- **The 60/40 video split is inside the dev videos.** Splitting all videos would put held-out videos into tuning. Seeded (20261207), by video.
- **Pool size.** Up to 100 candidates per branch (the indexer raises a smaller request to the result limit), cut to 100 after fusion; the saved benchmark runs used 200. `compare_saved.py` checks a run against `.benchmarks/diverse-run6-*`.
- **The tag branch is empty** (the benchmark sends no tags), and **the keyword branch never fired** on the first live run: `websearch_to_tsquery` requires every word, and no full question matched. `analyze.py` finds such rows from the pools and does not test them.
- **Reranker scores are per (question, text)**, so each config's top 12 is re-ordered from scores collected once for the union of needed texts. The model id is not reported by the RPC.
- `opening` and `timestamp` questions cannot be answered by plain retrieval (their routing is outside retrieval); `table_content_only.csv` drops them.

## Run it

The collector needs RabbitMQ and the **indexer built from this branch** (it must accept `includeBranchScores`; an older indexer makes the collector
fail every item with a clear error). Same container recipe as `eval/rag/diverse-live-eval.cjs`:

To avoid restarting the live indexer, run the branch's indexer beside it on a private RabbitMQ with a read-only
database session, and set `INDEX_RABBITMQ_URL` for the collector (embeddings and reranking stay on `RABBITMQ_URL`).
`side-indexer.compose.yml` is that stack.

```sh
# 1. collect pools (read-only; resumable with --resume <dir>); copy eval/lib, eval/rag and eval/retrieval_ablation into the container first
node eval/retrieval_ablation/collect.cjs search --cases eval/rag/datasets/rag-diverse-v1.jsonl \
  --reel-map .benchmarks/diverse-reel-map.json --git-commit <sha of this branch> --results-root /tmp/out
# 2. on any machine: tune weights on dev videos, list the reranker scores still needed
python3 eval/retrieval_ablation/analyze.py eval/results/retrieval/<ts> --stage retrieval   # no reranker needed
python3 eval/retrieval_ablation/analyze.py eval/results/retrieval/<ts>                      # writes needed_rerank.json
# 3. score the needed texts (read-only), then analyse again with the reranker
node eval/retrieval_ablation/collect.cjs rerank --run eval/results/retrieval/<ts>
python3 eval/retrieval_ablation/analyze.py eval/results/retrieval/<ts>
```

Outputs in `eval/results/retrieval/<ts>/`: `table.csv` (one row per config x scope, test videos, with CIs), `table_all_videos.csv`, `table_content_only.csv`,
`temporal.csv`, `comparisons.csv` (tests, Holm p, intervals), `convex_grid.csv`, `convex_sensitivity.svg` (dev videos), `split.json`, `analysis.json`, `summary.md`
(generated from the tables, including components that do not help), `manifest.json` (git commit, flags, dataset sha, times).

Tests: `cd eval/retrieval_ablation && python3 -m unittest` and `node --test eval/retrieval_ablation/`.
