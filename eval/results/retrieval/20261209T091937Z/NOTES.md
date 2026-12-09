# Goal 2b: does the keyword branch matter? (read before using the tables)

Two runs on the same 242 reviewed dev questions, 22 videos, 3 scopes (726 records each, none dropped, no errors), same pool size (100 per
branch), same configs, metrics, dev/test video split (`split.json` is byte-identical to the first run: 13 dev / 9 test videos, 102 test
questions per scope) and paired tests (McNemar on Recall@5, sign-flip on reciprocal rank, Holm within each family, cluster bootstrap over
videos). Tables are for test videos.

| Run | Folder | Query sent | Keyword mode |
|---|---|---|---|
| (a) | `20261209T090358Z` | production planner query for the 35 questions that have one, the question for the other 207 | `all_words` (today) |
| (b) | `20261209T091937Z` (this folder) | whole question | `any_words` (OR of the words, `ts_rank`) |

## Step 1: does the keyword branch fire in production?
- **No, not on any query we could see.** Of the 242 dev questions, 80 have a recorded planner query string in Langfuse
  (`rag.hierarchy-shadow` observations; the `rag.workflow` trace keeps the plan but not its text): 35 hybrid plans and 45 vector-only plans.
  Vector-only plans send no query text to the keyword branch. The other 162 have no string (206 had a recorded e2e conversation, 198 a
  plan; timestamp and opening reads log none), so they are unmeasured.
- The 35 hybrid strings are real rewrites (5 to 25 words, mean 14). Under `all_words` they returned **0 keyword hits in all 105 searches
  (35 queries x 3 scopes)**. With 35 queries the data cannot rule out a rate up to about 8% per query. The earlier proxy on the saved v8
  replay traces (long template-like planner queries, fixture chunk text) also gave 0 of 241.
- So with today's `all_words` query, production retrieval is effectively dense-only plus the reranker. Run (a) therefore repeats the
  first run's result: **keyword_only returns nothing and vector_only, no_keyword_branch, rrf_k10/k100 and convex_tuned rank every pool
  exactly like `full`.** Only the reranker row is informative, and it is not significant (Holm p >= 0.3 in every scope).
  Only 14% of questions got a production query, so (a) is a weak test even if the branch could fire.

## Step 4: run (b), where the keyword branch fires (93% to 100% of pools; median 45 to 73 of about 100 candidates)
Test videos, difference vs `full` (RRF k=60 plus reranker). Significant = Holm p < 0.05 and the bootstrap interval excludes 0.

| Row | reel | mixed:4 | whole |
|---|---|---|---|
| `full` MRR / R@5 | 0.665 / 0.794 | 0.595 / 0.726 | 0.512 / 0.657 |
| `keyword_only` R@5 | **-0.167** (sig) | **-0.196** (sig) | **-0.382** (sig) |
| `vector_only` = `no_keyword_branch` R@5 | +0.039 | +0.049 | +0.020 |
| `vector_only` MRR | +0.008 | +0.036 | -0.018 |
| `convex_tuned` MRR (weights 0.7 / 0.3 / 0) | +0.013 | +0.042 | +0.012 |
| `rrf_k10` MRR | +0.020 | +0.038 | +0.014 |
| `rrf_k100` MRR | +0.001 | +0.010 | -0.009 |
| `no_reranker` MRR | **-0.096** (sig) | **-0.089** (sig) | -0.066 |

- **Does the keyword branch help, hurt or do nothing?**
  - In (a): nothing, because it never fires.
  - In (b): it does not help. It alone is far worse than the dense branch, and adding it to the dense branch is not significantly different
    from dense alone. The point estimates lean towards removing it in reel and mixed scope (R@5 +0.04 / +0.05, nothing in whole).
    "No significant difference" is not "equal": nine test videos give wide intervals.
- **Convex vs RRF k=60 on test videos:** convex_tuned is nominally ahead in MRR in all three scopes (+0.013 / +0.042 / +0.012), none
  significant (Holm p >= 0.32 for MRR; Recall@5 +0.029 / +0.059 / +0.020, Holm p >= 0.89). The weights were picked on dev videos from a grid that
  now carries information (34 distinct values over 66 triples), but the choice (0.7 / 0.3 / 0) is close to dense-only. No fusion variant
  (k=10, k=100, convex) is shown better than RRF k=60.
- **Reranker:** in (b) removing it hurts MRR significantly in reel and mixed scope, in (a) it does not. A plausible reading is that the
  reranker repairs the order after the OR-keyword branch injects noise. This was not tested.
- **Is `any_words` worth proposing? Not on this evidence.** It makes the branch fire but gives no measurable gain over dense retrieval.
  A likely cause: `ts_rank` has no inverse document frequency and the `simple` configuration keeps stopwords, so filler words match
  most chunks and weigh as much as content words. A keyword mode with stopword removal or IDF weighting would be a different, untested
  change. The default is unchanged.

## Caveats and differences from the plan
- Only 35 of 242 questions have a production query (14%), and 45 more are vector-only plans. For the rest (a) uses the question, as asked.
- 9 test videos, 102 questions per scope; p-values treat questions as independent, intervals respect video clustering.
- The branch ran from the live indexer image (`9d01db23`) with only `dist/.../main.js` replaced by the build of commit `0fe6c9d7`
  (no schema or dependency change since); the manifest commit was passed with `--git-commit`. It ran on the homelab beside the live
  indexer, on its own broker with a read-only database session, and was removed afterwards. Embeddings and reranker are the live ones.
- The tag branch is still empty (the dataset has no tags), so `no_tag_branch` equals `full`; `no_section_summaries` equals `full` by construction.
- `production_queries.json` in the (a) folder is the exact query file (sha256 in the manifest).
- Frozen prompts untouched: `node eval/freeze.cjs --check` passes.
