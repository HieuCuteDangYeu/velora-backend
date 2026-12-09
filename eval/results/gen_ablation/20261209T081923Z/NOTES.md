# Generation ablation, 160 held-out cases (2026-12-09)

Seven configs x 160 cases = 1,120 items, none failed or timed out. Judge v2.4 (Claude juror only, claude-haiku-4-5-20251001, temperature 0).
Frozen at tag `paper-freeze-20261209`. Nothing tuned. Per-item files are in the archive named in `manifest.json` (`archive.path`, `archive.sha256`), not in git.

Files: `table.csv` (per config, CIs), `comparisons.csv` (each config vs full: paired bootstrap, permutation, McNemar, Holm), `table_visual.csv`, `table_latency.csv`, `table_citations.csv`, `table_abstention_by_type.csv`, `failures.csv` (empty), `generation-summary.json`, `langfuse-link.json`.

## Result (68 judged cases; significant = Holm p < 0.05 and CI excludes 0)
- transcript_only: significant. Combined 0.921 -> 0.525; VISUAL 0.89 -> 0.00 (abstains on all 20).
- naive_rag: significant, but 136/160 turns end in FAILURE_FALLBACK (it skips router and planner); compared on the 41 cases both answered. Root cause not investigated.
- no_sufficiency_check: abstention 28.8% -> 0.6% (significant); combined and pass not significant.
- no_verifier: faithfulness -0.095 (significant); combined and pass not significant after Holm.
- no_reranker, no_evidence_guardrail: no effect. no_reranker is uninformative in a replay (lexical retrieval, stubbed reranker).
- no_section_summaries: not run; it would equal full (USE_SECTION_SUMMARIES only switches section-level transcript search, serving has it off).

## Caveats
- No held-out nuggets: combined = claim faithfulness; nugget recall not computed. Only 68 of 160 cases are judged.
- Abstention precision is below 1 for every config (ACCESS_DENIAL and some CLARIFICATION also end NO_CONTEXT); compare configs, not the absolute value.
- Replay on frozen fixtures with the production models; latency was measured one request at a time on one laptop.
