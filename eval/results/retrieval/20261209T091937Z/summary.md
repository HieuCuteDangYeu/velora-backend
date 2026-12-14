# Retrieval ablation summary

Stage: **production** (production = reranker applied to the top 12; retrieval = no reranker anywhere).
Questions: 726 question-scope records from 22 dev videos (dev 13 videos for weight tuning, test 9 videos for reporting). Dropped for missing rerank scores: 0.
Convex weights chosen on dev videos only: vector 0.7, keyword 0.3, tag 0.0 (mean dev MRR 0.615). All comparisons below are on the test videos.

## What the pools hold
- vector branch: returned something in 726 of 726 records, at most 100 candidates.
- keyword branch: returned something in 709 of 726 records, at most 95 candidates.
- tag branch: returned something in 0 of 726 records, at most 0 candidates.

## Which components help (configuration vs full, test videos)
Significant = Holm-adjusted p < 0.05 on the test AND the cluster-bootstrap interval of the difference excludes 0.

- **vector_only**: no significant difference. reel recall5 +0.039 [+0.008, +0.073] p_holm=1 (not significant); reel mrr +0.008 [-0.024, +0.045] p_holm=1 (not significant); mixed:4 recall5 +0.049 [-0.009, +0.104] p_holm=1 (not significant); mixed:4 mrr +0.036 [-0.003, +0.066] p_holm=0.379 (not significant); whole recall5 +0.020 [-0.046, +0.084] p_holm=1 (not significant); whole mrr -0.018 [-0.071, +0.033] p_holm=1 (not significant)
- **keyword_only**: full is better (component helps). reel recall5 -0.167 [-0.227, -0.106] p_holm=0.000107 (significant); reel mrr -0.114 [-0.148, -0.074] p_holm=0.0007 (significant); mixed:4 recall5 -0.196 [-0.262, -0.118] p_holm=1.34e-05 (significant); mixed:4 mrr -0.114 [-0.171, -0.054] p_holm=0.0021 (significant); whole recall5 -0.382 [-0.465, -0.299] p_holm=2.67e-10 (significant); whole mrr -0.257 [-0.334, -0.183] p_holm=0.0007 (significant)
- **no_tag_branch**: uninformative. ranks every pool exactly like full; not tested.
- **no_keyword_branch**: no significant difference. reel recall5 +0.039 [+0.008, +0.073] p_holm=1 (not significant); reel mrr +0.008 [-0.024, +0.045] p_holm=1 (not significant); mixed:4 recall5 +0.049 [-0.009, +0.104] p_holm=1 (not significant); mixed:4 mrr +0.036 [-0.003, +0.066] p_holm=0.379 (not significant); whole recall5 +0.020 [-0.046, +0.084] p_holm=1 (not significant); whole mrr -0.018 [-0.071, +0.033] p_holm=1 (not significant)
- **no_reranker**: full is better (component helps). reel recall5 -0.010 [-0.082, +0.051] p_holm=1 (not significant); reel mrr -0.096 [-0.141, -0.051] p_holm=0.0066 (significant); mixed:4 recall5 -0.049 [-0.083, -0.013] p_holm=0.75 (not significant); mixed:4 mrr -0.089 [-0.143, -0.013] p_holm=0.0192 (significant); whole recall5 -0.049 [-0.096, +0.000] p_holm=1 (not significant); whole mrr -0.066 [-0.149, +0.019] p_holm=0.355 (not significant)
- **no_section_summaries**: not testable. identical to full by construction: production does not serve section-level (hierarchical) retrieval. Its effect needs that path switched on (not measured here).
- **rrf_k10**: no significant difference. reel recall5 +0.010 [-0.022, +0.043] p_holm=1 (not significant); reel mrr +0.020 [-0.010, +0.056] p_holm=0.912 (not significant); mixed:4 recall5 +0.010 [-0.034, +0.050] p_holm=1 (not significant); mixed:4 mrr +0.038 [-0.001, +0.065] p_holm=0.374 (not significant); whole recall5 +0.010 [-0.035, +0.067] p_holm=1 (not significant); whole mrr +0.014 [-0.018, +0.057] p_holm=1 (not significant)
- **rrf_k100**: no significant difference. reel recall5 +0.010 [+0.000, +0.029] p_holm=1 (not significant); reel mrr +0.001 [-0.002, +0.006] p_holm=1 (not significant); mixed:4 recall5 +0.000 [-0.025, +0.028] p_holm=1 (not significant); mixed:4 mrr +0.010 [-0.001, +0.020] p_holm=0.379 (not significant); whole recall5 +0.000 [-0.037, +0.040] p_holm=1 (not significant); whole mrr -0.009 [-0.039, +0.024] p_holm=1 (not significant)
- **convex_tuned**: no significant difference. reel recall5 +0.029 [+0.000, +0.064] p_holm=1 (not significant); reel mrr +0.013 [-0.014, +0.041] p_holm=1 (not significant); mixed:4 recall5 +0.059 [+0.026, +0.093] p_holm=0.898 (not significant); mixed:4 mrr +0.042 [+0.001, +0.067] p_holm=0.329 (not significant); whole recall5 +0.020 [-0.039, +0.078] p_holm=1 (not significant); whole mrr +0.012 [-0.018, +0.045] p_holm=1 (not significant)

Removing these hurts significantly: keyword_only, no_reranker.
No significant difference from full: vector_only, no_keyword_branch, rrf_k10, rrf_k100, convex_tuned.
Rows that say nothing on this data: no_tag_branch, no_section_summaries.


## Caveats
- Gold is the existing rag-diverse-v1 dev split (REVIEWED, verdict answered), not the older 168-question file, which is no longer in the repository. Held-out rows are never read.
- Every configuration re-ranks one pool per question and scope: up to 100 candidates per branch (the indexer raises the requested pool to the result limit), not the 200 of the saved benchmark runs; the union is cut to 100 by RRF k=60. Check saved_run_check.md.
- The benchmark sends no tags, so the tag branch is empty. The keyword branch requires every word of the query, so full-sentence questions may never match: see 'What the pools hold'.
- Production does not serve section-level retrieval, so no_section_summaries equals full by construction. The generated section summary text is not read at answer time at all.
- opening and timestamp questions carry no content words; plain retrieval cannot find them (their routing lives outside retrieval). table_content_only.csv drops them.
- p-values treat questions as independent; intervals respect video clustering. Few test videos means wide intervals and low power: non-significant does not mean equal.
- Models are judged by overlap with a single gold interval, so a correct nearby moment outside the interval counts as a miss. IoU is limited by chunk length.
