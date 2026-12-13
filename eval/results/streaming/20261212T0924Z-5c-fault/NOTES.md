# Goal 5c: follow-up of the 5b limitations (2026-12-12)

Branch `paper/streaming-5c`, from `paper/streaming-5b`. Everything here ran on the laptop (isolated stack, loopback) or read-only/gated on the homelab.

## 1. Fault trials on the fixed build (isolated stack)

Build under test: `indexing-fix-wt` at 0394a001 (master 0ef9b6e7 plus the segment-retry fix and the Cloudflare adapter; the persist, projection, activation and Qdrant code is the code of 0ef9b6e7). Same harness as Goal 5 (`eval/streaming/fault.cjs`), 5 trials per scenario, one control. Disposable PostgreSQL 18 / Qdrant v1.20.0 / RabbitMQ 3.13 containers, migrations from the repo applied with `prisma migrate deploy`.

| scenario | trials | recovered | probes | probe violations | divergence after recovery | time p50 / max (s) |
|---|---|---|---|---|---|---|
| baseline | 5 | 5 | 131 | 0 | 0 | 1.3 / 11.3 (publish to searchable) |
| kill mid-job (SIGKILL) | 5 | 5 | 3129 | 0 | 0 | 124.2 / 125.2 (fault to consistent) |
| kill in persist | 5 | 5 | 148 | 0 | 0 | 6.9 / 7.2 |
| duplicate delivery | 5 | 5 | 963 | 0 | 0 | 36.7 / 67.5 |
| Qdrant restart | 5 | 5 | 1140 | 0 | 0 | 15.7 / 128.5 |
| control (point removed on purpose) | 1 | 1 | 11 | 0 | n/a | detected by all three detectors |

Compared with Goal 5 the results are the same: no violation, no divergence. The mid-job kills and the Qdrant restart all landed mid-job (5 of 5 each). Two small differences: the Goal 5 `duplicate` row had 17 trials from repeated runs, this one has 5; and the control's live probe saw no violation in its 11 ticks (Goal 5: 1 in 22), while the post-injection detectors flagged missing point, orphan point and partial table, so the control still shows the detectors work. `fault_scenarios.csv`, `trials.jsonl`/`fault_trials.jsonl`. Raw worker logs: `~/Documents/velora-eval-archives/streaming-5c/fault-logs`.

Not covered: these trials do not include the 5b transcription path; they test persistence, projection and activation.

## 2. Non-fatal metadata path, live (`metadata_degraded.json`)

The real `AiServiceAdapter` (RabbitMQ client, 120 s timeout) and the real `ExtractHierarchicalMetadataUseCase` ran against the isolated broker with no AI consumer. Result: no exception, the creator's title and tags kept, `failedCalls: 2`, `skippedCalls: 4` of 6 planned calls (5 sections plus the roll-up), 240 s in total, all 5 sections returned. Limit: this is the use case and the adapter, not a full index job through the workflow. Observation (not changed): the stored `metadataDegradedReason` for a timeout is a stack trace string, not the words "timed out".

## 3. Transcription retry fix (PR #149, merged as d6cc4064)

Retries before the fix were immediate and the stored `attemptCount` was added to the in-memory counter, so a redelivered job found its budget used up. Now each delivery gets `INDEX_SEGMENT_MAX_ATTEMPTS` attempts with an exponential pause (`INDEX_SEGMENT_RETRY_BACKOFF_MS`, default 2000 ms). Unit tests: on the unchanged code exactly the 3 new tests for pause, fresh budget and bound fail; after the fix 11/11 pass. Not shown live: no segment failed in the 160 requests below, so the fix itself was not exercised against a real Groq failure. **Not deployed at the time of writing** (see section 6).

## 4. Groq vs Cloudflare Workers AI (`../20261212T1000Z-5c-transcription/`)

20 segments of 300 s cut from the CC BY long talks with the media worker's own ffmpeg flags (Opus 32 kbps in Ogg, median 1.2 MB), each sent twice per variant, one request at a time, from inside the homelab ai-service container (the host where the Groq failures happened). Same Whisper model on both sides (`whisper-large-v3-turbo`).

| | ok | median s [95% CI] | p95 s | words differing from Groq (median / p90) |
|---|---|---|---|---|
| Groq | 40/40 | 33.6 [28.1, 47.2] | 64 | reference |
| Cloudflare defaults | 40/40 | 22.1 [18.4, 25.9] | 32.9 | 3.6 % / 8.7 % |
| Cloudflare, `condition_on_previous_text=false` | 40/40 | 16.8 [15.7, 21.2] | 40.7 | 3.6 % / 6.2 % |
| Cloudflare, `vad_filter=true` | 40/40 | 22.7 [19.0, 26.1] | 39.6 | 3.8 % / 8.7 % |

All 160 requests succeeded; with 40 per arm the 95 % Wilson interval for 40/40 is 91 to 100 %, so success rate cannot rank the providers here. Both returned a time for every word. Repeats were identical. Text differences are small and spread out: I found no passage of 12 or more words that one provider had and the other lacked in the two segments with the largest length difference. Agreement is measured against Groq, not against a human transcript, so it shows the providers are close, not which is more accurate. Latency is dominated by upload from the homelab; the latency gap is a property of this network path. No request hit a rate limit (Cloudflare's published limit is 720 requests per minute; this test sent about 2 per minute). Not measured: long-term reliability, Vietnamese or Chinese audio, music or silence (hallucination behaviour), cost at production volume (Cloudflare list price $0.000513 per audio minute).

## 5. Cleanup and environment

- **Orphan index rows.** The 4 old failed reels (`4b9bedfa`, `16afd930`, `f155e2f9`; `7c2c76b4` stale PROCESSING since 2026-11-29) had no content-service reel. With approval, rows were backed up (`~/Documents/velora-eval-archives/streaming-5c/orphan-rows-backup-20261212.txt`, sha256 7f838c39a784...) and `index.delete_reel` sent for each. Result: indexing attempts 4 to 0, `VectorReelState` tombstones (`deleted: true`) for the 4. The reply said `deleted:false` (nothing active to remove). A few projection rows (1 projection, 2 tasks, 1 quality review) of the older reel were still present about 90 minutes later (they belong to a reel whose state is now a deletion tombstone; I did not remove them by hand).
- **Laptop media workers** updated from `2baae052...-amd64` to `0ef9b6e7...-amd64` at 2026-12-12 09:44 UTC (old `image.env` kept as `image.env.bak-2baae052-20261212`). Both units came up and consumed.
- **Isolated stack** removed: containers, volume, network, the pulled PostgreSQL 18 and RabbitMQ images; the disposable password file was shredded.
- The homelab temp copy of the audio segments in the ai-service container was removed (needed root); no credentials were printed or stored; the comparison used the container's own environment.

## 6. Deploy of the fixes (2026-12-12)

PR #149 merged as d6cc4064 but did not deploy: velora-node-2 (France VPS; mail, Langfuse, Loki, second call-media node) was unreachable on SSH and Tailscale, `deploy-node2` failed, and the homelab smoke check failed on `call-media-2` (d6cc4064), then on node-2's node-exporter (a42f29c1, after #150 made call-media-2 optional). Both releases rolled back; the rollback itself reported "failed" (the containers kept running from the `velora-rollback/*` tags, with the same image ids as before, no unhealthy container, public gateway answering). #151 (dd5cae09) made node-2 optional in the pipeline (rollout step non-blocking with a warning, node-exporter target `host_optional`, Loki steps skip when Loki cannot be reached at all). dd5cae09 deployed at 12:36Z. One CD run failed once on a `toomanyrequests` from public.ecr.aws and succeeded on rerun of the failed jobs. After the deploy: `ai-service` and both indexers run the CI images (image ids equal the Docker Hub digests, retry setting present in the indexer bundle), indexers are on the Qdrant overlay pinned to dd5cae09 and `ensure-reel-indexing-qdrant --check` is ok. Transcription is still Groq. Node-2 has not been rolled out and is still unreachable at the time of writing. Gate weakening to state in the paper's limitations: while node-2 is down, a release is no longer checked against node-2 metrics or Loki.

## 7. Freshness re-run on the fixed build, Groq vs Cloudflare (2026-12-12 and 13)

Same harness, same 30 videos, same Goal 5 "before" run as in 5b. Production served build dd5cae09 (arm 1, Groq, `20261212T1437Z-5c-groq/`) and then, after switching the homelab to `AI_TRANSCRIPTION_PROVIDER=cloudflare` (`@cf/openai/whisper-large-v3-turbo`), the same build and later 272e7546 (arm 2, `20261212T2046Z-5c-cloudflare/`). The Groq arm also ran three extra 53-59 min talks (`031fc5c8`, `1c7eab0e`, `252da3e6`) that are not in `videos.json`; they are left out of the comparison below (33/33 indexed in that arm, 0 violations). Times are seconds from Reel.createdAt, p50 with 95 % bootstrap interval, tables from `table_before_after.csv` ("same videos as before only", interrupted reel excluded, see below).

| group | arm | indexed | playable p50 [CI] | searchable p50 [CI] | searchable p95 |
|---|---|---|---|---|---|
| 100 s clips | Groq | 9/9 | 40.7 [14.2, 43.7] | 152.3 [121.1, 176.7] | 182.1 |
| 100 s clips | Cloudflare | 10/10 | 36.5 [11.7, 40.6] | 157.6 [88.2, 172.4] | 197.4 |
| 5-9 min clips | Groq | 10/10 | 127.5 [100.7, 149.1] | 351.6 [316.6, 388.8] | 413.0 |
| 5-9 min clips | Cloudflare | 9/9 | 114.6 [91.9, 147.6] | 312.9 [237.0, 335.6] | 336.2 |
| 15-60 min talks | Groq | 10/10 | 184.7 [85.3, 745.3] | 648.8 [343.0, 1263.3] | 1419.9 |
| 15-60 min talks | Cloudflare | 10/10 | 178.0 [66.1, 691.2] | 736.2 [348.5, 1196.6] | 1472.4 |

- **Result.** All intervals overlap in every group. End to end there is no measurable difference between the providers, although Cloudflare was about a third faster per 300 s segment in the section 4 test (22 vs 34 s median): transcription is only part of the path and the 10-reel groups cannot resolve a gain of that size. Reliability: 0 failed attempts and 0 probe violations in the complete reels of both arms; the retry fix was not exercised by a real Groq failure in either arm.
- **Interrupted reels.** The harness died with `spawnSync ssh ETIMEDOUT` twice: Groq reel `099b9161` (its probe started 40 min after the reel was already visible, readyAt 157 s after creation) and Cloudflare reel `3be4da1b` (21 probes). Both are counted as indexed, but their timing columns are read from the `excluding-interrupted-reel/` tables above; the full tables are kept next to them.
- **Stalled reel (Cloudflare arm, first start).** Reel `0886b5ea` (`fa7d3ab9`) was not published for 2 h 53 min. Cause: the projection worker re-opened every finished DELETE task of a revoked projection every 5 minutes without limit (`reconcile()`); with about 750 such tasks (788 revoked projections after the November-December test deletions) it needed about 2.6 tasks/s against 1 task/s, and `claim()` serves reels in `reelId` order, so the new reel waited. Not a transcription fault: transcription, embedding and the SQL write of that reel finished within 4 minutes. Fixed in PR #152 (272e7546): only tasks created in the last hour are re-opened. On a disposable Postgres and Qdrant, master re-opens a 2-hour-old finished DELETE task and the fix does not; after the deploy the backlog went to 0 pending tasks. The harness then re-uploaded that video (recorded `0886b5ea`, clean); the stalled reel is not in the table. The `qdrant-reel-vector-store.integration.spec.ts` spec fails all 22 tests on master (it builds the store without the artifact storage the code needs) and was not used.
- **Probe-dependent numbers.** Searchable time is the first reader-visible probe tick, so a late-starting probe inflates it (the Groq reel above). It is not the same as the publish time of the vector projection.

## 8. Cleanup after the freshness runs

Groq arm: 33 reels, `allClean`. Cloudflare arm: 31 reels (30 recorded plus the stalled one), `allClean`, 0 errors; storage sweep over all results folders: 169 reels checked, 0 objects left. Afterwards: 0 `[paper-test]` reels in the content database, no `paper-*` sessions on the indexing database, 0 pending projection tasks. The `reel_index_short_dlq` message from 2026-12-03 is not from these runs and was left alone. The R2 credentials were copied to a mode-600 scratch file and shredded.

## 9. Not done yet

- **Production still runs Cloudflare transcription** (arm 2). Rollback: restore `.env` from `env-backup-cf-transcription-20261212T204557Z` and `env.sha256.before-cf-transcription-20261212T204557Z`, recreate ai-service and both indexers, run the Qdrant ensure check.
- **Live rollback drill** of the Qdrant-overlay rollback: not done. The two real rollbacks in section 6 show that the controller restores the same image ids and reports "failed" although the stack stays healthy.
- **Node-2 rollout** after it returns; until then releases are not checked against node-2 metrics or Loki.
- **Retry fix against a real Groq failure**: not exercised (unit tests and the fault trials only).
- `metadataDegradedReason` is a stack-trace string for timeouts (observation only).

## 10. Transcription provider and retrieval (2026-12-13)

Follow-up to section 7: the same Groq-vs-Cloudflare question measured on retrieval quality, with 17 videos re-uploaded per arm and 181 questions. Overall retrieval is a tie; Vietnamese is worse on Groq (diacritics dropped in some segments), and Cloudflare loops on two short Vietnamese videos. Details, tables and limits: `eval/results/transcription/20261213T0710Z-retrieval/NOTES.md`. The run found two more bugs, both fixed and live (Cloudflare glued word tokens, PR #153; merge tie-order, PR #154). Production was switched back to Groq for the second arm and left there.
