# Sources

Every run below is registered in `eval/paper/sources.json` with the sha256 of its whole file tree and the commit that last touched it. The build refuses a changed or unlisted run.

| run | role | files in run | files read | manifest | last commit |
|---|---|---|---|---|---|
| `retrieval/20261209T091937Z` | retrieval ablation, run b (main): whole question, any_words keyword mode | 1465 | NOTES.md, comparisons.csv, manifest.json, summary.md, table.csv, table_all_videos.csv, table_content_only.csv, temporal.csv | manifest.json | `5fae84a9` |
| `retrieval/20261209T090358Z` | retrieval ablation, run a: production planner queries, all_words keyword mode | 1466 | analysis.json, manifest.json | manifest.json | `5fae84a9` |
| `judge-v2-report/20261209T070528Z` | judge noise, Judge v2 against the old judge | 4 | summary.json | manifest.json | `b6c264ca` |
| `judge-v2-jury/20261208T102413Z` | judge jury, Claude against GPT on the development 100 | 205 | summary.json | manifest.json | `96fd13c8` |
| `gen_ablation/20261209T163918Z` | generation ablation on the held-out cases (Goal 4b) | 16 | NOTES.md, comparisons.csv, manifest.json, production-settings.json, table.csv, table_citations.csv | manifest.json | `2e7a2a42` |
| `human-calibration/20261217T145746Z` | human calibration, labellers A and B (B labelled the full set) | 7 | NOTES.md, agreement.csv, ppi.csv, ranking.csv, scores_by_config.csv | manifest.json | `aa7dca55` |
| `streaming/20261210T025923Z` | streaming freshness before the fix, fault scenarios, HLS seek offsets | 20 | NOTES.md, fault_scenarios.csv, hls_seek.json | manifest.json | `3b3479b9` |
| `streaming/20261211T1015Z-5b` | streaming freshness after the fix (Goal 5b) | 13 | NOTES.md, table_attempts.csv, table_before_after.csv, table_stage_shares_before_after.csv | manifest.json | `9ba29dd3` |
| `streaming/20261212T0924Z-5c-fault` | fault scenarios re-run on the fixed build (Goal 5c) | 5 | NOTES.md, fault_scenarios.csv | none (registry substitute) | `1a01c1b8` |
| `streaming/20261212T1437Z-5c-groq` | freshness on the fixed build, Groq transcription (Goal 5c) | 13 | table_before_after.csv | none (registry substitute) | `3e9e45c1` |
| `streaming/20261212T2046Z-5c-cloudflare` | freshness on the fixed build, Cloudflare transcription (Goal 5c) | 15 | table_before_after.csv | none (registry substitute) | `3e9e45c1` |
| `streaming/20261212T1000Z-5c-transcription` | Groq against Cloudflare on 20 real audio segments | 3 | table_transcription_providers.csv | none (registry substitute) | `7a13c9ef` |
| `transcription/20261213T0710Z-retrieval` | retrieval and transcript accuracy, Groq index against Cloudflare index | 18 | NOTES.md, breakdown_mixed4_rerank.csv, breakdown_mixed4_retrieval.csv, breakdown_reel_rerank.csv, breakdown_reel_retrieval.csv, transcript_accuracy.csv, transcript_diagnostics.csv | none (registry substitute) | `1a01c1b8` |
| `stats-9a/20261214T224126Z` | video-level statistics for retrieval and streaming (Goal 9A): cluster tests, per-video consistency, paired freshness tests, bounds, cost model, power | 17 | attempts_monitored.csv, cluster_comparisons.csv, cost_model.csv, cost_residuals.csv, freshness_mcnemar.csv, freshness_wilcoxon.csv, icc.csv, per_video_consistency.csv, per_video_differences.csv, power.csv, summary.json, zero_event_bounds.csv, zero_event_claims.csv | manifest.json | `67d798b8` |
| `stats-9b/20261215T025918Z` | video-level and repeated-run statistics for the generation ablation (Goal 9B): cluster tests, PPI with video bootstrap, repeat-run summary, labeller B packet | 14 | cluster_comparisons.csv, ppi_video.csv, repeats_conclusions.csv, repeats_differences.csv, repeats_other_metrics.csv, repeats_per_config.csv, summary.json | manifest.json | `4e13abb5` |
| `stats-9b/20261214T232058Z` | Goal 9B repeated replay, run 2 (generation of full, no_sufficiency_check, no_verifier; per-item files archived outside the repository) | 3 | generation-summary.json, manifest.json | manifest.json | `4e13abb5` |
| `stats-9b/20261215T005125Z` | Goal 9B repeated replay, run 3 (generation; per-item files archived outside the repository) | 3 | generation-summary.json, manifest.json | manifest.json | `4e13abb5` |
| `stats-9b/20261215T005154Z` | Goal 9B Judge v2.4 scoring of run 2 (per-item files archived outside the repository) | 2 | manifest.json | manifest.json | `4e13abb5` |
| `stats-9b/20261215T021611Z` | Goal 9B Judge v2.4 scoring of run 3 (per-item files archived outside the repository) | 2 | manifest.json | manifest.json | `4e13abb5` |
| `hls/20261216T1745Z` | HLS experiments (Goal 11): citation seeking, segment length trade-off and adaptive bitrate quality of experience on copies of the 30 freshness videos; session logs, packaging log, analysis tables, validation on an Android emulator | 27 | abr_summary.csv, abr_tests.csv, manifest.json, packaging_retime.csv, packaging_summary.csv, seek_summary.csv, segment_tests.csv, start_summary.csv, validation_gap.csv, validation_segments.csv | manifest.json | `fc9a78c9` |
| `models/20261217T0030Z` | audit of the development model comparisons (Goal 12): scores-only extracts of the saved development runs, recomputed with video-level statistics | 23 | audit_contrasts.csv | manifest.json | `10953e07` |
| `models/20261217T0430Z-answers` | answer models in the fixture replay: Llama 3.3 70B, Llama 4 Scout, gpt-oss-120b and local Gemma 4 E2B, scores only (Goal 12); per-item files archived outside the repository | 7 | answer_cells.csv, answer_contrasts.csv | manifest.json | `83a42b2e` |
| `models/20261217T0130Z-retrieval` | embedding and reranker models on the retrieval-ablation protocol, side indexes only (Goal 12) | 24 | arms.csv, contrasts.csv, models.csv | manifest.json | `10953e07` |
| `dataset-v2/20261221T2100Z-spot-check` | Goal 13A: owner's spot check of 60 retrieval rows, answer-case error from the nugget review, T2 sensitivity design counts (aggregates only) | 5 | spot_check_answer_cases.csv, spot_check_retrieval.csv, spot_check_strata.csv, t2_sensitivity_design.csv | manifest.json | `c50ffd44` |
| `retrieval-v3/20261221T1552Z` | Goal 13B: the frozen retrieval ablation (T1 configurations) on the held-out videos: text-free candidate pools, reranker scores and every table | 11 | by_reference_tier.csv, comparisons.csv, old_vs_new.csv, sensitivity_without_detail.csv, table.csv | manifest.json | `0a8fc58d` |
| `freshness-v3/20261221T1554Z` | Goal 13B: freshness of the Goal 13A ingestion run by the RQ1 method (OLS and Theil-Sen per video minute, success rates, consistency bounds, T1 target decisions) | 8 | by_duration_class.csv, consistency_bounds.csv, cost_model.csv, success_rates.csv, t1_targets.csv | manifest.json | `c23d9937` |
| `models-v3/20261221T1521Z-retrieval` | Goal 13B: the T13 model rows (multilingual-e5-large, bge-reranker-v2-m3, mMARCO, no reranker) on the held-out videos | 14 | arms.csv, contrasts.csv | manifest.json | `0e9d2729` |
| `generation-v3/20261222T0654Z-analysis` | Goal 13B: generation ablation on the Goal 13A answer cases (five configurations, three replays, Judge v2.4), old 68 reused from Goal 4b | 20 | comparisons.csv, old_vs_new.csv, replays.csv, table.csv, verifier_outcomes.csv | manifest.json | `36bee878` |
| `models-v3-answers/20261222T1100Z-analysis` | Goal 13B: T12 answer-model rows (Llama 4 Scout, local Gemma 4 E2B) on the 234 new answer cases, configuration full, Judge v2.4; per-item files archived outside the repository | 10 | answer_contrasts.csv, answer_table.csv | manifest.json | `21dc29f0` |
| `ux-v3/20261223T1812Z` | Goal 13B: user experience through the public chat endpoint (100 + 20 answerable/unanswerable at concurrency 1, 30 at concurrency 2), Langfuse stage timings, T4 decisions | 14 | latency.csv, rates.csv, stages.csv | manifest.json | `14075a59` |
| `stats-9b/20261217T145847Z` | Goal 9B item 4: human A against human B agreement (B's export of the full labelling page; the 30 packet items as a subset) | 4 | agreement_AB.csv | manifest.json | `aa7dca55` |

## Documents quoted

- `docs/rag-diverse-benchmark-2026-11-19.md`: the November benchmark document: the 0.78 / 0.91 retrieval figures and the Whisper large-v3 against large-v3-turbo check (`73ad1a45`)
- `.env.example`: default transcription model setting (AI_TRANSCRIPTION_MODEL) (`e083e11f`)

## Runs without a manifest.json

Five runs were written by scripts that did not produce a manifest: `streaming/20261212T0924Z-5c-fault`, `streaming/20261212T1000Z-5c-transcription`, `streaming/20261212T1437Z-5c-groq`, `streaming/20261212T2046Z-5c-cloudflare`, `transcription/20261213T0710Z-retrieval`. They are pinned by tree hash in the registry instead. That proves the files have not changed since the registry was written; it does not record the build, flags or models at run time the way a manifest does (the run NOTES.md files state them).

## Newer runs in the same families that were not used

none

These are Goal 5 re-runs and repeats without manifests or notes (three files each). They were listed and set aside; none is read.
