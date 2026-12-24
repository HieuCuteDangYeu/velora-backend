# Targets, Goal 13B (results v3)

Targets and decision rule: `eval/dataset-v2/PREREG.md` section 1 (met and confirmed = point estimate and the relevant interval bound both satisfy the target; met, not confirmed = only the point estimate; not met otherwise; every part must hold). Intervals are 95%, video-level (bootstrap over videos, 2,000 resamples, seed 20261218). Rows marked descriptive are sensitivity analyses and decide nothing.

| target | measured value [95% CI] | verdict | experiment |
|---|---|---|---|
| **T1 freshness**: every new video playable; short-reel median playable <= 60 s; p90 searchable <= 300 s; 0 reader-visible violations | 100% playable: 60/60 attempts, Wilson [0.940, 1.000]<br>median playable, short reels (30 videos) 34.4 s [26.6, 44.5] vs <= 60 s<br>p90 searchable, short reels 186.7 s [169.4, 309.6] vs <= 300 s<br>consistency violations 0/60 attempts (one-sided 95% upper bound 4.87%) | **met, not confirmed** | freshness-v3 (`t1_targets.csv`, `success_rates.csv`, `consistency_bounds.csv`) |
| **T2 retrieval**: Recall@5 (one reel) >= 0.85 on held-out videos; MDE for paired MRR <= 0.05 | Recall@5, one-reel scope, mean of per-video values over 45 videos with 5+ rows (pooled set): 0.848 [0.807, 0.888] vs >= 0.85 (per question, beside it: 0.855 [0.818, 0.892])<br>MDE for paired MRR with PREREG SD 0.1144 and 45 videos: 0.0489 vs <= 0.05 (observed SD 0.0825 gives 0.0352) | **not met** | retrieval-v3 (`summary.json`, `table.csv`) |
| **T3 answers**: faithfulness >= 0.95; combined >= 0.80; unanswerable declined >= 95% | faithfulness (primary, 242 cases) 0.925 [0.897, 0.951] vs >= 0.95<br>combined (primary) 0.788 [0.754, 0.820] vs >= 0.80<br>faithfulness (new only, 174 cases) 0.914 [0.878, 0.947] vs >= 0.95<br>combined (new only) 0.767 [0.725, 0.807] vs >= 0.80<br>unanswerable declined (84 cases, primary set: old 68 + new) 1.000 [video bootstrap 1.000, 1.000; Wilson 0.956, 1.000] vs >= 0.95<br>unanswerable declined (60 cases, new set, the replication) 1.000 [video bootstrap 1.000, 1.000; Wilson 0.940, 1.000] vs >= 0.95<br>(descriptive) sensitivity 1, 101 unflagged: combined 0.848 [0.793, 0.892], faithfulness 0.966 [0.930, 0.991]<br>(descriptive) sensitivity 2, 156: combined 0.787 [0.748, 0.824], faithfulness 0.926 [0.888, 0.959] | **not met** | generation-v3 (`table.csv`; three replays, Judge v2.4) |
| **T4 user experience**: median first answer text <= 15 s; median final <= 30 s; first citation overlaps the gold moment in >= 70% of answerable questions | median first answer text 30.1 s [26.5, 34.3] vs <= 15 s<br>median final answer 30.2 s [26.5, 34.3] vs <= 30 s<br>first citation overlaps the gold moment (lenient rule, all answerable, n=81) 0.457 [video bootstrap 0.382, 0.526] vs >= 0.70<br>first citation IoU > 0 on cases whose gold timing was not flagged (n=50) 0.440 [video bootstrap 0.314, 0.560] (as in the brief, descriptive beside the pre-registered rule) | **not met** | ux-v3 (`latency.csv`, `rates.csv`) |

## Verdict per part

- T1 freshness: met, not confirmed: 100% playable: 60/60 attempts, Wilson [0.940, 1.000]
- T1 freshness: met and confirmed: median playable, short reels (30 videos) 34.4 s [26.6, 44.5] vs <= 60 s
- T1 freshness: met, not confirmed: p90 searchable, short reels 186.7 s [169.4, 309.6] vs <= 300 s
- T1 freshness: met and confirmed: consistency violations 0/60 attempts (one-sided 95% upper bound 4.87%)
- T2 retrieval: not met: Recall@5, one-reel scope, mean of per-video values over 45 videos with 5+ rows (pooled set): 0.848 [0.807, 0.888] vs >= 0.85 (per question, beside it: 0.855 [0.818, 0.892])
- T2 retrieval: met and confirmed: MDE for paired MRR with PREREG SD 0.1144 and 45 videos: 0.0489 vs <= 0.05 (observed SD 0.0825 gives 0.0352)
- T3 answers: not met: faithfulness (primary, 242 cases) 0.925 [0.897, 0.951] vs >= 0.95
- T3 answers: not met: combined (primary) 0.788 [0.754, 0.820] vs >= 0.80
- T3 answers: met and confirmed: unanswerable declined (84 cases, primary set: old 68 + new) 1.000 [video bootstrap 1.000, 1.000; Wilson 0.956, 1.000] vs >= 0.95
- T4 user experience: not met: median first answer text 30.1 s [26.5, 34.3] vs <= 15 s
- T4 user experience: not met: median final answer 30.2 s [26.5, 34.3] vs <= 30 s
- T4 user experience: not met: first citation overlaps the gold moment (lenient rule, all answerable, n=81) 0.457 [video bootstrap 0.382, 0.526] vs >= 0.70

## Notes

- T3 decline rate: the verdict uses the Wilson lower bound (0.957 with 84 of 84 on the primary set; 0.940 with 60 of 60 on the new set), as the PREREG known-limit sentence says; the video-level bootstrap is degenerate (all 1.0).
- T3 parts on the new-only set are descriptive; the verdict rows, the decline rate included (84 of 84, PREREG section 2), use the primary set (old 68 + new 174); the new-set decline rate (60 of 60) is shown beside it as the replication.
- T4 was run through the public chat endpoint on 2026-12-24 (01:12 to 02:33 +07): 147 of 150 questions completed (one timeout, one connection error, one AI_UNAVAILABLE). The first streamed text arrives within 100 ms of the final message, so the two medians are the same measurement in practice. The gold overlap rate is counted on the 81 answerable questions with a timed gold moment (the others have none); 8 of 128 completed answerable questions (3 videos) were refused with "not available in this conversation" and count as misses. Declines were classified once more from the answers kept outside git because the client's first pattern missed the standard decline wording (applied to every answer; see the run manifest).
- T4 refusals "not available in this conversation" (8 answerable questions, 3 videos): the sufficiency step refuses when a quoted title with an episode or part number is not the stored title; the benchmark reels were stored as `[paper-test] ...` while the questions quote the real title (test-setup artefact; retrieval had found the evidence). Without the 5 affected timed questions the overlap rate is 37 of 76 = 0.487, still below 0.70.
- Two figures differ in the last digit between documents by construction: the short-reel playable upper bound is 44.5 s here (PREREG bootstrap: 2,000 resamples, seed 20261218) and 44.1 s in T16A (RQ1 method: 10,000 resamples, seed 20261207), same point estimate 34.4 s; the per-question one-reel Recall@5 is 296/346 = 0.8555 rounded from 0.85549, printed 0.855 here and 0.856 in T15D/FINDINGS because the build rounds the 4-decimal CSV value a second time (see FINDINGS-v3).
- T4 latency is a single-region measurement of one host pair (homelab ai-service, Cloudflare Llama 3.3 70B, a laptop hosting the local models); host load is in the run (`load.jsonl`, `summary.json`).
