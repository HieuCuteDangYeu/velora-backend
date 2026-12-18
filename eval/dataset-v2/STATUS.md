# Goal 13A status (2026-12-18, written when the run was stopped)

**Stopped at step 3 (ingestion): 11 of 60 videos done, one more indexed but not recorded, 48 not uploaded.**

Why: production login stopped working at about 10:28 UTC. `user-service` logs `P1001 Can't reach database server at velora-velora-db-2.k.aivencloud.com:20083`
(441 errors in the hour before 10:37 UTC) and `auth-service` answers `500 Login failed`. The name `velora-velora-db-2.k.aivencloud.com` no longer resolves
(NXDOMAIN from the homelab and from the laptop). That is the Aiven Singapore service that holds the user and AI-service databases (see the 2026-11-18 migration).
No production setting was touched by this run. Nothing can be uploaded until login works again.

Run directory: `eval/results/freshness-v2/20261218T0942Z` (resumable; `inflight.json` names the video that was in flight: `A2P8isdxv9o`, reel `ce68e293-e6b4-4d50-a794-f460caf17f38`, indexing COMPLETED
on the server at 10:21:49 UTC; the harness could not record it because its status poll needs a login. Its original probe logs are saved as `*.orig` next to the other logs).

Partial T1 numbers (11 short reels, all playable, all indexed on the first attempt, 0 failed, 0 timed out):
time to playable median 36 s (max 118 s); time to searchable median 126 s (max 193 s); 7,025 consistency probes, 0 violations.
These are not the T1 result: that needs all 60 videos.

Done and independent of the outage: sources file (60 videos, replacements recorded), fixtures downloaded (60), retrieval rows with captions
(220 candidates from 31 videos: 209 REVIEWED, 11 REJECTED; held-out text in `.benchmarks/dataset-v2/`), answer-case driver, snapshot exporter,
indexed-tier reference builder, nugget set `heldout-v3`, spot-check packet builder and the Wilson-interval script, second-freeze support in `freeze.cjs`.

To resume once login works: `VELORA_TEST_EMAIL=... VELORA_TEST_PASSWORD=... node eval/streaming/freshness.cjs --videos test-data/reel-integration/diverse-v3 --out eval/results/freshness-v2/20261218T0942Z --logs ~/Documents/velora-eval-archives/freshness-v2-logs/20261218T0942Z --groups shortLane,long`
(the video in flight is finished first; the harness now waits out a login 429 instead of retrying once a second).
