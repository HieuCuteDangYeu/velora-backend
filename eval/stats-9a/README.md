# Goal 9A: stronger statistics for retrieval and streaming

```sh
eval/stats-9a/run                        # write eval/results/stats-9a/<utc timestamp>/ (CSVs, STATS-9A.md, manifest.json)
eval/stats-9a/run --check <run dir>      # regenerate into a temp folder; fail if any output differs byte for byte, or an input changed
python3 -m unittest discover -s eval/stats-9a -p 'test_*.py'
python3 -m unittest discover -s eval/stats    -p 'test_*.py'     # known-answer tests of the new functions (velora_stats_ext.py)
```

Python standard library only. Committed data only: retrieval run b (`items/`, `rerank/`, `split.json`, `comparisons.csv`) and the streaming runs
named in `eval/paper/sources.json`. The run first verifies those runs against the registry's tree hashes and refuses to continue if one changed.
Existing result files are never written; a new folder is created for each run and never overwritten.

| item | module | outputs |
|---|---|---|
| 1 video-level tests, Holm in the original families | `retrieval9a.cluster_comparisons` | `cluster_comparisons.csv`, `significance_changes.csv` |
| 2 ICC, design effect, per-video better/worse/tied | `retrieval9a.icc_rows`, `video_rows` | `icc.csv`, `per_video_consistency.csv`, `per_video_differences.csv` |
| 3 MDE and videos needed | `retrieval9a.power_rows` | `power.csv` |
| 4 paired freshness (Wilcoxon, Hodges-Lehmann, exact McNemar) | `streaming9a.paired_searchable`, `mcnemar_rows` | `freshness_wilcoxon.csv`, `freshness_mcnemar.csv` |
| 5 cost model (OLS, Theil-Sen, video bootstrap) | `streaming9a.cost_model` | `cost_model.csv`, `cost_residuals.csv` |
| 6 zero-event bounds | `streaming9a.zero_event_rows` | `zero_event_bounds.csv`, `zero_event_claims.csv`, `attempts_monitored.csv`, `fault_trials.csv` |
| 7 report | `report9a.py` | `STATS-9A.md`, `summary.json` |

The retrieval part rebuilds every per-question value with the code that wrote `comparisons.csv` (`eval/retrieval_ablation/analyze.py`) and
checks that it reproduces each committed interval and p-value before computing anything new. The streaming part cross-checks every row of the
committed `table_attempts.csv` against `freshness.jsonl` (video, group, duration, indexed or failed) and stops on a mismatch.
Seeds and resample counts are in `manifest.json` (seed 20261207, 10,000 resamples; the sign-flip test is exact when at most 16 videos have a non-zero difference).
