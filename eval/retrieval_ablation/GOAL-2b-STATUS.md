# Goal 2b status (branch `paper/retrieval-ablation-2`, 2026-12-09)

**The two live runs have not been done, so there is no `eval/results/retrieval/<ts>/` for 2b yet.** What exists and what is missing:

## Done and tested
- **`KEYWORD_QUERY_MODE`** = `all_words` (default) | `any_words`, settable per request like the other flags (`experimentFlags`, needs
  `AI_EVAL_OVERRIDES_ENABLED=true`). It travels to the index inside the existing `fusion` override
  (`libs/common/src/ai/rag-experiment-flags.ts`), because the retrieval adapter is on the freeze list and must not change.
  `any_words`: OR of the words as the index's own parser reads them (`to_tsvector('simple')`, so no query text can add an operator),
  ranked by `ts_rank`. The default SQL is byte-identical (golden test). Checked on a real Postgres 16: `all_words` 0 hits and
  `any_words` 3 hits on a question; operators, quotes and an empty text are inert; Vietnamese works.
- **Collector**: `collect.cjs search --query-source <json> --keyword-mode any_words`. A listed row is embedded, searched and reranked
  with its production query, the others with the question; the manifest records the keyword mode and how many rows had a production
  query. `freeze --check` passes.
- **`langfuse_queries.cjs`**: reads the planner queries of the 206 dev questions that have a recorded e2e conversation
  (`.benchmarks/diverse-e2e-*.json`, newest run 2026-12-07) from Langfuse `rag.workflow` traces by session id, writes
  `queries.json` and `queries.collect.json`. Untested against a real Langfuse.

## Blocked
1. **Langfuse**: no `LANGFUSE_*` keys on this machine and the API (node-2, `100.86.68.16:13000`) is not reachable from it directly.
   Needs the keys and the documented SSH tunnel, or the script run where they already are.
2. **Side indexer on the homelab**: the collector needs an indexer built from this branch (it must know `fusion.keywordQueryMode`).
   `ssh velora-homelab` works, but `docker` there does not answer from a non-interactive session (`docker ps` on the OrbStack socket
   timed out after 15 s), so nothing was started.

## Step 1, proxy only (not the answer to the question)
The planner queries recorded in the saved v8 development replay traces (both cohorts, 240 dev cases, 299 queries; local, no Langfuse
needed) against the fixture chunk text of the same cases (`proxy/`). Not the live index, not the rag-diverse questions, and chunk
text is `evidenceText` only.

| Plan mode | queries | all_words >= 1 hit | any_words >= 1 hit | mean words | share of the case's chunks matched by any_words |
|---|---|---|---|---|---|
| REEL_HYBRID (uses the keyword branch) | 241 (129 distinct) | **0** | 241 | 25.1 | 97.5% |
| REEL_VECTOR (sends no query text) | 58 | 0 | 29 | 6.1 | 46.5% |

The production planner copies the question into its query (mostly "spanning 11.68-56.38 seconds of ..." templates in this set), so
the all-words keyword branch does not fire on these either. Under `any_words` nearly every chunk matches, so the order rests on
`ts_rank` alone. That function has no inverse document frequency and the `simple` configuration removes no stopwords, so common
words weigh as much as content words (seen on a four-chunk example, where "the weather is nice today" outranked "noodle recipe"
for a question about noodles). Whether that hurts on the real index is what run (b) is for.
