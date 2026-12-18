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

Remaining: steps 4 to 7 (retrieval rows for videos without captions, answer cases and nuggets, hashes, spot-check packet, freeze).
