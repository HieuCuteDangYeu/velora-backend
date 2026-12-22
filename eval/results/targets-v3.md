# Targets, Goal 13B (results v3)

Targets and decision rule: `eval/dataset-v2/PREREG.md` section 1 (met and confirmed = point estimate and the relevant interval bound both satisfy the target; met, not confirmed = only the point estimate; not met otherwise; every part must hold). Intervals are 95%, video-level (bootstrap over videos, 2,000 resamples, seed 20261218). Rows marked descriptive are sensitivity analyses and decide nothing.

| target | measured value [95% CI] | verdict | experiment |
|---|---|---|---|
| **T1 freshness**: every new video playable; short-reel median playable <= 60 s; p90 searchable <= 300 s; 0 reader-visible violations | 100% playable: 60/60 attempts, Wilson [0.940, 1.000]<br>median playable, short reels (30 videos) 34.4 s [26.6, 44.5] vs <= 60 s<br>p90 searchable, short reels 186.7 s [169.4, 309.6] vs <= 300 s<br>consistency violations 0/60 attempts (one-sided 95% upper bound 4.87%) | **met, not confirmed** | freshness-v3 (`t1_targets.csv`, `success_rates.csv`, `consistency_bounds.csv`) |
| **T2 retrieval**: Recall@5 (one reel) >= 0.85 on held-out videos; MDE for paired MRR <= 0.05 | Recall@5, one-reel scope, mean of per-video values over 45 videos with 5+ rows (pooled set): 0.848 [0.807, 0.888] vs >= 0.85 (per question, beside it: 0.855 [0.818, 0.892])<br>MDE for paired MRR with PREREG SD 0.1144 and 45 videos: 0.0489 vs <= 0.05 (observed SD 0.0825 gives 0.0352) | **not met** | retrieval-v3 (`summary.json`, `table.csv`) |
| **T3 answers**: faithfulness >= 0.95; combined >= 0.80; unanswerable declined >= 95% | faithfulness (primary, 242 cases) 0.925 [0.897, 0.951] vs >= 0.95<br>combined (primary) 0.788 [0.754, 0.820] vs >= 0.80<br>faithfulness (new only, 174 cases) 0.914 [0.878, 0.947] vs >= 0.95<br>combined (new only) 0.767 [0.725, 0.807] vs >= 0.80<br>unanswerable declined (60 cases, new set) 1.000 [video bootstrap 1.000, 1.000; Wilson 0.940, 1.000] vs >= 0.95<br>(descriptive) sensitivity 1, 101 unflagged: combined 0.848 [0.793, 0.892], faithfulness 0.966 [0.930, 0.991]<br>(descriptive) sensitivity 2, 156: combined 0.787 [0.748, 0.824], faithfulness 0.926 [0.888, 0.959] | **not met** | generation-v3 (`table.csv`; three replays, Judge v2.4) |
| **T4 user experience**: median first answer text <= 15 s; median final <= 30 s; first citation overlaps the gold moment in >= 70% of answerable questions | median first answer text <= 15 s; median final <= 30 s; first citation overlaps gold >= 70% | **not tested** | ux-v3 (not run) |

## Verdict per part

- T1 freshness: met, not confirmed: 100% playable: 60/60 attempts, Wilson [0.940, 1.000]
- T1 freshness: met and confirmed: median playable, short reels (30 videos) 34.4 s [26.6, 44.5] vs <= 60 s
- T1 freshness: met, not confirmed: p90 searchable, short reels 186.7 s [169.4, 309.6] vs <= 300 s
- T1 freshness: met and confirmed: consistency violations 0/60 attempts (one-sided 95% upper bound 4.87%)
- T2 retrieval: not met: Recall@5, one-reel scope, mean of per-video values over 45 videos with 5+ rows (pooled set): 0.848 [0.807, 0.888] vs >= 0.85 (per question, beside it: 0.855 [0.818, 0.892])
- T2 retrieval: met and confirmed: MDE for paired MRR with PREREG SD 0.1144 and 45 videos: 0.0489 vs <= 0.05 (observed SD 0.0825 gives 0.0352)
- T3 answers: not met: faithfulness (primary, 242 cases) 0.925 [0.897, 0.951] vs >= 0.95
- T3 answers: not met: combined (primary) 0.788 [0.754, 0.820] vs >= 0.80
- T3 answers: met, not confirmed: unanswerable declined (60 cases, new set) 1.000 [video bootstrap 1.000, 1.000; Wilson 0.940, 1.000] vs >= 0.95
- T4 user experience: not tested: median first answer text <= 15 s; median final <= 30 s; first citation overlaps gold >= 70%

## Not run

- T4 (user experience) was **not tested**: node-2 (second Mongo shard, Langfuse) was unreachable from 2026-12-20 15:00 UTC, so the public chat endpoint answered HTTP 504 on conversation creation. Client, plan (seed 20261218) and analysis are committed; run `node eval/stats-13b/ux13b.cjs run --plan ~/Documents/velora-eval-archives/goal13b/ux-plan.json --out <dir>` when it is back, then re-run `targets13b.py --ux <dir>`.
- T3 decline rate: the verdict uses the Wilson lower bound (0.940 with 60 of 60), as the PREREG known-limit sentence says; the video-level bootstrap is degenerate (all 1.0).
- T3 parts on the new-only set are descriptive; the verdict rows use the primary set (old 68 + new 174).
