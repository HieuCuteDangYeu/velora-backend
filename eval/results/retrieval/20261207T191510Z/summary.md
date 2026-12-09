# Retrieval ablation summary

Stage: **production** (production = reranker applied to the top 12; retrieval = no reranker anywhere).
Questions: 726 question-scope records from 22 dev videos (dev 13 videos for weight tuning, test 9 videos for reporting). Dropped for missing rerank scores: 0.
Convex weights chosen on dev videos only: vector 0.7, keyword 0.3, tag 0.0 (mean dev MRR 0.585). All comparisons below are on the test videos.

## What the pools hold
- vector branch: returned something in 726 of 726 records, at most 100 candidates.
- keyword branch: returned something in 0 of 726 records, at most 0 candidates.
- tag branch: returned something in 0 of 726 records, at most 0 candidates.

## Which components help (configuration vs full, test videos)
Significant = Holm-adjusted p < 0.05 on the test AND the cluster-bootstrap interval of the difference excludes 0.

- **vector_only**: uninformative. ranks every pool exactly like full; not tested.
- **keyword_only**: uninformative. returns no candidate for any question; not tested.
- **no_tag_branch**: uninformative. ranks every pool exactly like full; not tested.
- **no_keyword_branch**: uninformative. ranks every pool exactly like full; not tested.
- **no_reranker**: no significant difference. reel recall5 -0.010 [-0.072, +0.046] p_holm=1 (not significant); reel mrr -0.029 [-0.083, +0.022] p_holm=0.338 (not significant); mixed:4 recall5 -0.010 [-0.070, +0.040] p_holm=1 (not significant); mixed:4 mrr -0.017 [-0.077, +0.047] p_holm=0.587 (not significant); whole recall5 +0.029 [+0.000, +0.064] p_holm=0.375 (not significant); whole mrr -0.012 [-0.066, +0.050] p_holm=0.711 (not significant)
- **no_section_summaries**: not testable. identical to full by construction: production does not serve section-level (hierarchical) retrieval. Its effect needs that path switched on (not measured here).
- **rrf_k10**: uninformative. ranks every pool exactly like full; not tested.
- **rrf_k100**: uninformative. ranks every pool exactly like full; not tested.
- **convex_tuned**: uninformative. only the vector branch returned anything, so it can differ from full only in the order of exact ties; not tested.

Removing these hurts significantly: none.
No significant difference from full: no_reranker.
Rows that say nothing on this data: vector_only, keyword_only, no_tag_branch, no_keyword_branch, no_section_summaries, rrf_k10, rrf_k100, convex_tuned.
The tuned convex weights mean nothing when the other branches are empty: every weighting gives the same ranking.

## Caveats
- Gold is the existing rag-diverse-v1 dev split (REVIEWED, verdict answered), not the older 168-question file, which is no longer in the repository. Held-out rows are never read.
- Every configuration re-ranks one pool per question and scope: up to 100 candidates per branch (the indexer raises the requested pool to the result limit), not the 200 of the saved benchmark runs; the union is cut to 100 by RRF k=60. Check saved_run_check.md.
- The benchmark sends no tags, so the tag branch is empty. The keyword branch requires every word of the query, so full-sentence questions may never match: see 'What the pools hold'.
- Production does not serve section-level retrieval, so no_section_summaries equals full by construction. The generated section summary text is not read at answer time at all.
- opening and timestamp questions carry no content words; plain retrieval cannot find them (their routing lives outside retrieval). table_content_only.csv drops them.
- p-values treat questions as independent; intervals respect video clustering. Few test videos means wide intervals and low power: non-significant does not mean equal.
- Models are judged by overlap with a single gold interval, so a correct nearby moment outside the interval counts as a miss. IoU is limited by chunk length.
