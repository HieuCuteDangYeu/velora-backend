# Read this before using the tables

Run: 2026-12-08 (UTC 2026-12-07T19:15Z). 242 reviewed dev questions with verdict `answered`, 22 dev videos (the request's
"168 questions / 27 videos" file is not in the repository), x 3 scopes = 726 records, all collected, none dropped.
Test videos for the tables: 9 (102 questions per scope). Held-out rows were not read.

## Only one comparison is informative
- **Reranker:** removing it makes no significant difference (Holm p >= 0.05 and the intervals include 0).
- **No component is shown to help.** Everything else could not be tested on this data:
  - The **keyword branch never fired** (0 of 726 records). It uses `websearch_to_tsquery`, which requires every word of the
    query; the collector sends the whole question. A one-word probe on one reel matched 20 of its 22 chunks, so the branch
    works. So `vector_only`, `no_keyword_branch`, `rrf_k10`, `rrf_k100` and `convex_tuned` are the same ranking as `full`
    (up to the order of exact distance ties), and `keyword_only` returns nothing.
  - The **tag branch is empty** (no tags are sent): `no_tag_branch` equals `full`.
  - `no_section_summaries` equals `full` by construction.
- **Convex weights vs RRF k=60:** no result. The chosen weights (0.7 / 0.3 / 0) are the tie-break default, every weighting
  ranks the same, and `convex_sensitivity.svg` / `convex_grid.csv` carry no information beyond that.

Not measured: how often production's own query strings (written by the router/planner) match the keyword branch.

## Differences from the plan
- **Pool:** up to 100 candidates per branch, not 50. The indexer raises `candidateLimit` to at least the result limit (100).
  `manifest.json` and the items record the requested 50. The saved benchmark runs used 200.
- **Indexer:** built from `fc5a9b10` and run beside the live one on its own broker with a read-only database session
  (`side-indexer.compose.yml`); nothing live was restarted. Collector code: the manifest's commit.
- **Models:** embeddings `BAAI/bge-m3` (`bge-m3-tei-v1`), reranker `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`
  (read from the live ai-service settings; the RPC does not report it). Index version `reel-index-v2`.

## Check against the saved runs (`saved_run_check.md`)
Same 140 questions on 18 videos, question and gold unchanged since `df1cb487`. Before reranking (the saved runs had no
reranker) all six differences are within noise. All six are slightly negative, and reel Recall@5 only just includes 0
(-0.021 [-0.045, 0.000]). The smaller pool and later re-indexing are possible causes; neither was tested.

## Where section summaries are used
- Written: `apps/reel-indexing-service/src/application/use-cases/extract-hierarchical-metadata.use-case.ts` (one summary
  per section, only when the uploader's metadata is weak and the transcript is long or has several sections).
- Used: the same file rolls them into the reel-level title, description and tags. Title and tags are then part of every
  section's and chunk's search text.
- Stored only: `build-hierarchical-index.use-case.ts` saves it as `ReelSection.derivedSummary` (LONG reels);
  `validate-persisted-semantic-candidate.use-case.ts` falls back to it only for a document with no evidence text.
- **Never read at answer time.** The `USE_SECTION_SUMMARIES` flag actually switches section-level search
  (`apps/ai-service/src/infrastructure/adapters/deterministic-retrieval-engine.adapter.ts`), which searches the section's
  transcript text, not its summary. In production serving is off (`RAG_HIERARCHICAL_RETRIEVAL_ENABLED=false`) and the
  shadow comparison is on (`RAG_HIERARCHICAL_RETRIEVAL_SHADOW_ENABLED=true`).
