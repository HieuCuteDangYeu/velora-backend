# Goal 2b status (branch `paper/retrieval-ablation-2`, 2026-12-09)

**Finished 2026-12-09 (evening).** Both live runs are in `eval/results/retrieval/20261209T090358Z` (a) and `20261209T091937Z` (b); the answers to step 1 and step 4 are in `20261209T091937Z/NOTES.md`. The text below is the earlier status, kept for the record; its "Blocked" part no longer applies (the homelab engine was restarted, see memory `homelab-orbstack-freeze-20261209`).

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

## Step 1 query extraction (2026-12-09, Langfuse node-2 through an SSH tunnel via the homelab, read-only)
The `rag.workflow` snapshot keeps the plan but **not the query text** (`queries: []`). The strings are in the `rag.hierarchy-shadow`
observations (field `query`), which production emits for each search. Of the 242 dev questions: 206 have a recorded e2e conversation,
203 a trace, 198 a retrieval plan (153 hybrid, 45 vector). **Only 80 have a query string** (35 hybrid, 45 vector); the rest were
answered from timestamp/opening reads that log none. The 35 hybrid strings are 5-25 words (mean 14), one query each, genuinely
rewritten ("how to credit authors when compiling other creators' works"). `queries.json` is kept in the scratchpad (not committed).

## Blocked
**Homelab docker.** The Docker engine on `velora-homelab` (OrbStack) does not answer: `docker ps` hangs and a direct `_ping` on
`/Users/quan/.orbstack/run/docker.sock` times out (curl rc 28), though the forwarded TCP ports (5432, 5672, ...) accept connections
and `http://127.0.0.1:80` there returns nothing in 5 s. The side indexer cannot be built or started, so no live run was made.
I killed the five `docker ps` processes my own attempts left behind and changed nothing else.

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
