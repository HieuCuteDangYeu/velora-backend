# Goal 13A status (2026-12-19)

**Step 3 (ingestion) is done: 60 of 60 videos, 0 failed, 0 timed out, 0 consistency violations.** Run folder: `eval/results/freshness-v2/20261218T0942Z`
(`freshness.jsonl`, `playable.json`, `t1_summary.json`, `t1_per_video.csv`, `manifest.json`; raw probe and SQL logs are archived outside git, hash in the manifest).

T1 (definitions of PREREG.md; `python3 -B eval/dataset-v2/t1_summary.py <run folder>`):

| | short reels (30, <= 180 s) | without the 2 flagged videos (28) | long videos (30) |
|---|---|---|---|
| time to playable, median / p90 / max | 34.4 / 68.6 / 96.0 s | 32.8 / 64.7 / 96.0 s | 474 / 2,052 / 2,455 s |
| time to searchable, median / p90 / max | 134.7 / 186.7 / 1,189 s | 130.0 / 184.0 / 211.8 s | 998 / 2,512 / 3,149 s |

Targets: every video playable PASS; short median playable <= 60 s PASS; short p90 searchable <= 300 s PASS; 0 violations in 190,573 probe ticks PASS.
Incidents and harness deviations are in `DEVIATIONS.md` (Aiven outage, one crash-loop-affected video, one resumed video, one storage `PUT 500`).

Steps 4 to 6 done (held-out text is in `.benchmarks/`, not here):
- Retrieval rows: 336 (317 REVIEWED, of which 244 answered; 19 REJECTED) over 45 videos; k = 45 with the old held-out videos, MDE for paired MRR 0.0489 (target <= 0.05).
- Answer cases: 234 = 174 content (60 videos; 60 need speech and frames) + 60 unanswerable; 1,078 draft nuggets; hashes in `eval/nuggets/heldout-v3.sha256.json`.
- Spot-check packet: 60 retrieval rows + 24 content + 6 unanswerable cases in `.benchmarks/dataset-v2/spot-check/`; labels become an error rate with `eval/dataset-v2/spot_check.py`.

Remaining: step 7 (freeze) and the final report.
