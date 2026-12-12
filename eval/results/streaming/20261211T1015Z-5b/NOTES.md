# Goal 5b: fix, deploy, re-measure

Production now runs master `0ef9b6e7` with no hand patches. The metadata (title and tag) step no longer fails an index job, delayed outbox events fire on a poll, and the rollback keeps the Qdrant overlay. Freshness was re-measured on the deployed build: 38 uploads, one at a time, then cleaned up.

Files: `manifest.json`, `table_before_after.csv`, `table_stage_shares_before_after.csv`, `table_attempts.csv`, `fig_cdf_before_after.png`, `fig_stage_shares_before_after.png`, `outbox_dispatch_lag.json`, `cleanup.json`, `cleanup_verification.json`. The repeat run is in `../20261211T1015Z-5b-repeat/`. The Goal 5 first run (`../20261210T025923Z/`) is unchanged and is the "before fix" series. Per-reel logs are in an archive outside the repo (sha256 in the manifest).

## Result in one table

Time zero is the database `createdAt` of the reel. Searchable = first 200 ms probe tick at which readers can see the reel. Intervals: Wilson 95 % for success, bootstrap 95 % (10 000 resamples) for p50. Failed attempts count in the success rate and are never dropped.

| group | series | attempts | indexed (rate, Wilson 95 %) | playable p50 s [CI] / p95 / max | searchable p50 s [CI] / p95 / max | searchable ÷ duration p50 / p95 | reels/h |
|---|---|---|---|---|---|---|---|
| 100 s clips | before fix | 10 | 10 (1.00, 0.72–1.00) | 38.2 [15.5–44.3] / 51.4 / 56.5 | 154.3 [124.9–167.0] / 171.4 / 173.7 | 1.54 / 1.71 | 24.1 |
| 100 s clips | after fix | 10 | 10 (1.00, 0.72–1.00) | 39.5 [14.1–45.1] / 55.6 / 62.5 | 146.4 [124.9–164.9] / 180.9 / 191.3 | 1.46 / 1.81 | 25.2 |
| 5–9 min clips | before fix | 10 | 7 (0.70, 0.40–0.89) | 133.7 [109.7–155.5] / 222.2 / 264.1 | 383.9 [324.8–531.3] / 932.3 / 1104.2 | 0.80 / 1.91 | 7.6 |
| 5–9 min clips | after fix | 10 | 10 (1.00, 0.72–1.00) | 121.7 [91.1–154.9] / 187.5 / 203.5 | 334.9 [261.0–390.0] / 824.2 / 1142.1 | 0.75 / 1.63 | 9.3 |
| 15–60 min talks | before fix | 10 | 0 (0.00, 0.00–0.28) | 195.7 [65.8–895.4] / 968.1 / 986.9 | none indexed | none | none |
| 15–60 min talks | after fix, all 13 | 13 | 11 (0.85, 0.58–0.96) | 258.6 [151.5–830.6] / 1319.1 / 1551.2 | 1403.4 [484.0–1986.6] / 2561.0 / 2721.0 | 0.52 / 0.84 | 2.6 |
| 15–60 min talks | after fix, the 10 talks that were also in the first run | 10 | 8 (0.80, 0.49–0.94) | 236.5 [95.1–720.4] / 856.4 / 877.5 | 1396.0 [475.0–1588.3] / 1847.2 / 1986.6 | 0.52 / 0.85 | 3.2 |
| 15–60 min talks | after fix, incl. the 2 repeats | 15 | 13 (0.87, 0.62–0.96) | 258.6 [194.6–877.5] / 1280.4 / 1551.2 | 1403.4 [728.9–1672.2] / 2529.1 / 2721.0 | 0.52 / 0.83 | 2.7 |

"After fix" rows are the first attempt of every video. The three clips whose Qdrant-side probe data was incomplete were repeated; the 100 s clip row "all attempts" (13 attempts, 13 indexed) is in `table_before_after.csv`. The three extra talks (53, 59 and 59 min) did not exist in the first run, so the same-videos row is the fair comparison for talks. Reels per hour is indexed reels divided by the summed time to searchable, one reel at a time.

What the numbers support:

- **The fix is about success, not speed.** Talks went from 0 of 10 indexed to 8 of 10 on the same videos. The 5–9 min clips went from 7 of 10 to 10 of 10. The 100 s clips were fine before and after.
- **Median times did not move beyond noise.** 100 s clips: 154 s before, 146 s after, intervals overlap almost completely. 5–9 min clips: 384 s before, 335 s after, intervals 325–531 s and 261–390 s overlap. Talks have no before value. One run per series, so a modest speed-up cannot be excluded or shown.
- **A talk becomes searchable in about half its own length** (p50 0.52, p95 0.84 of the duration). Short clips take 0.75 to 1.5 times their length because the fixed queue and pipeline overhead dominates.
- **Stage shares** (indexed reels, `table_stage_shares_before_after.csv`): talks spend 35 % waiting in the media queue, 35 % in transcription and frames, 14 % waiting for the index job and 13 % in embedding; persist, project and activate together are 1.1 %. For 5–9 min clips the three final stages are 3.1 %, for 100 s clips 6.8 %. The index-wait share of the 5–9 min clips rose from 11.8 % to 29.0 % between runs; I did not investigate why.
- **Metadata degradation was never exercised live.** `metadataDegraded` = 0 on all 38 attempts, because no metadata call timed out at the new 60 s limit. The live data therefore cannot separate the effect of the longer timeout from the effect of making the step non-fatal. The non-fatal path is covered only by unit tests (timeout, truncation, success, circuit breaker).

## Consistency probes

| series | SQL probes | SQL violations | Qdrant-side probes | Qdrant-side violations |
|---|---|---|---|---|
| before fix (Goal 5) | 115 587 | 0 | not measured | n/a |
| after fix, incl. repeats | 139 500 | 0 | 26 258 | 0 |

A violation is a partly searchable reel, a mix of index attempts, or a Qdrant point without a PostgreSQL row. No fault was injected in this run, so this shows the normal path is consistent on the deployed build, not that faults are safe.

Probe incident: the first probes left `psql \watch` sessions open on the indexing database. They exhausted the database's 100-connection limit. I found no production service error in that window, but it was a real risk to a shared database. The harness now names its sessions, terminates them at the end of each reel, and fails the run if any remain; `qdrant-probe.cjs` is limited to 2 connections. At the end of the run there were 0 sessions named `paper-%` and 30 connections in total. The fix was applied while the run was in progress, so three clips (`070c97b2`, `1c610210`, `0bc48f52`) have incomplete Qdrant-side data from connection errors. They were repeated, and the repeat is complete.

## Failures after the fix

2 of 13 talks failed on their first attempt: `5ef93193` (39 min) and `47606612` (40 min), at `TRANSCRIBING_AUDIO_SEGMENTS`: "Audio segment 5 failed: Segment transcription failed" and the same for segment 4. During the run the service logs showed the Groq upload failing with `fetch failed`. This is a different, earlier fault than the metadata step, and I did not fix it. Both talks indexed on the repeat (first attempt, 0 violations), so it looks transient, but two talks do not prove that. Other measured numbers for them are in `table_attempts.csv`.

The stage name alone does not identify a cause: all 13 failed attempts in the first run carry the same stage, `TRANSCRIBING_AUDIO_SEGMENTS`, and the first-run rows have no error text because that harness did not select `last_error`. The first run's own NOTES attribute those 13 failures to the 8 s metadata timeout (from service logs); I did not re-check this per reel.

## Delayed outbox events (live check)

12 events due 600 s after creation were published with a lag behind their due time of 0.5 to 25.9 s (p50 16.4 s), all inside the 30 s poll interval (`outbox_dispatch_lag.json`). This was a busy system, not an idle one. The idle-system case is covered by the unit test, which fails without the fix.

## Part A to C, what was done

- **Hand patches:** `0b236dee` and `5e13ac73` are on master (squashed into `fb0d1cd6`). The indexer pin on the homelab was removed. All five running services use the CI images of `0ef9b6e7` (same image ids and registry digests, in the manifest), and `ensure-reel-indexing-qdrant --check` passes.
- **Why homelab-2 was offline:** it is a Windows laptop (WSL2) whose node-exporter was down since 2026-12-09, and the deploy smoke check demands every node-exporter target. I chose to mark it optional (`host_optional`) with a promtool test and a fake-curl test for the smoke script, in CI.
- **Deploy history:** #147 (`d5634137`) was merged but its deploy failed the smoke check, on stale pre-label Prometheus series of the optional node, and the automatic rollback ran. #148 (`0ef9b6e7`) fixed the check (promtool test: the old expression fails, the new one passes) and deployed cleanly.
- **Rollback:** the fix re-applies the Qdrant overlay in `rollback_from_snapshot`. `scripts/deploy/test-rollback-qdrant-overlay.sh` passes with the fix and fails without it. **The fixed rollback has not run live.** The rollback that did run live (after the failed #147 deploy) used the old controller and dropped the overlay again; I restored it by hand with `ensure-reel-indexing-qdrant --apply`.
- **Metadata step:** sequential calls, circuit breaker after 2 consecutive failures, timeout 60 s, output cap 1 024 tokens, failure marks `metadataDegraded` and a reason in the attempt's stored metadata and no longer fails the job. Unit tests cover timeout, truncation and success.
- **DLQ:** the 19 `[paper-test]` messages from Goal 5 were purged from `reel_index_long_dlq` after a backup, and on 2026-12-12 the 2 from this run (both with approval; sha256 of both backups in the manifest). Real-reel message `ec6577f4` in `reel_index_short_dlq` was left alone.
- **Failed real reels:** 4 old failed reels were re-indexed one at a time through `index.reindex_reel` with approval. **1 of 4 became searchable.** The other 3 returned `queued:false` and were not made searchable.

## Fault scenarios: not re-run

The fault table from Goal 5 is reused, not re-measured. Compared with the build Goal 5 measured, the changes on the path of those scenarios are: the metadata step and one optional field (`metadataDegraded`) in the stored metadata of the attempt, which a resumed job reads, and the outbox publish cadence. The persist, projection, activation, consumer idempotency and Qdrant client code is unchanged. That is a judgement from the diff, not a measurement; the fault trials were not repeated on the new images.

## Things that could affect the numbers

- **Laptop media worker restart.** Both laptop media worker units and the RabbitMQ tunnel unit were stopped and started together at 2026-12-11 18:02:23 UTC (the tunnel unit shows 3 automatic restarts; the workers 0). I did not do this and do not know the cause; a tunnel drop is consistent but unproven. The only reel in flight was the repeat of `47606612`, which was still queued: its media job started 6 min later, with 1 attempt and no redelivery, and its queue wait (925 s) matches its first run (831 s). I see no effect, but cannot exclude one.
- **Laptop media workers are not on master.** They run `media-processing-service:2baae052…-amd64`; CD never updates them. The digest check covers the homelab services only.
- **Single run per series, one host, one day.** Queue wait before the media job ranges from 43 s to 1 488 s across talks (median 230 s) and drives much of the spread in the talks' times.
- **The comparison is not a controlled experiment.** The before run had 3 fewer talks, different times of day, and a different harness (no Qdrant-side probe).

## Cleanup

`cleanup.cjs --apply` deleted all 38 `[paper-test]` reels (all owned by the test user; none belonged to anyone else): 38 API deletes (200), 38 source objects, 14 358 media objects, 38 HLS master playlists now 404. `--sweep-storage` was run as a dry run and found 0 leftover objects, so nothing was applied.

Checked separately afterwards (read-only, `cleanup_verification.json`): 0 reel rows, 0 indexing attempts and documents, 0 Qdrant points for the 38 ids (12 449 points of other reels untouched), 0 probe sessions. What remains:

- 114 published outbox events that mention the 38 reel ids (delivery history; nothing pending).
- 36 revoked `VectorProjection` tombstone rows in the indexing database.
- **`reel_index_long_dlq`: purged on 2026-12-12 with your approval.** It held 2 messages, found by a read-only peek: reel `8d458f53` (job `e881eca1`) and reel `95f54743` (job `08d80a01`), the first failed attempts of `5ef93193` and `47606612`. Both reels were already deleted. The tool wrote a backup first (in the archive folder, sha256 in the manifest) and removed only those two job ids. Afterwards the long index DLQ holds 0 messages, the media DLQs 0, and `reel_index_short_dlq` still holds the real-reel message `ec6577f4`, left on purpose.
- The two image tags I created on the homelab (`ai-service:4f451c40-metatimeout`, `velora-reel-indexing-qdrant:9d01db23-errlog`) were removed after the run. They were aliases: the same images are also the deploy controller's rollback tags for this release (`velora-rollback/*:20261211T092451Z-0ef9b6e73208`), so the images stay and **0 B was freed**. An overlay backup file still names the removed `9d01db23-errlog` tag; restoring that backup by hand would need the tag back. Docker build cache is 11.98 GB; none of it comes from this goal (I built nothing on the homelab; the one record from my own work is 126 B, from the Goal 2b build) and it was not pruned. Total freed: 0 B on the homelab, about 186 MB of scratch on the laptop.
- Homelab disk: 45 GB free (19 % used) before the run, before cleanup and after. Cleanup frees no host disk, because the test media was in R2.
- The 33 source videos stay on this laptop under `~/Documents/velora-eval-archives/streaming-videos-5b`.

## Limitations to state in the paper

- **The fault table comes from the earlier build.** The Goal 5 trials ran on the hand-patched build before the fix. They were not re-run on `0ef9b6e7`. From the diff, the persist, projection, activation and Qdrant client code is unchanged, but that is a judgement and not a measurement.
- **Two paths are tested only in isolation.** The fixed rollback has run only in a script, not live. The non-fatal metadata path has only unit tests, because no metadata call failed during the run.
- **Transcription failures.** 2 of 13 talks failed once on the audio segments (Groq upload) and indexed on a new attempt. Reading the code afterwards: a segment was retried up to 3 times with no pause, and the stored attempt count survived redelivery, so the retry lane (10 min) could not help: the job found the segment at its limit and failed at once with the default message "Segment transcription failed" (this fits the DLQ entries, `retries=2`). The archived rows keep only segment counts, so this is not confirmed per segment on those two reels. A fix is on branch `fix/transcription-segment-retry` (pause between attempts, fresh budget per delivery, tests); it is **not deployed**, so every number in this run was measured without it.
- **Three of the 4 old failed reels could not be re-indexed.** Investigated on 2026-12-12: they were not real reels. Their content-service rows no longer exist (the reels were deleted), so only indexing-database leftovers remained, which is why `index.reindex_reel` returned `queued:false`. The leftovers were backed up and removed; see `../20261212T0924Z-5c-fault/NOTES.md`.
- **Probe incident.** The measurement harness used up the production indexing database's 100 connections for a while. Nothing broke and the harness is fixed (named sessions, terminated per reel, checked at the end); keep it in mind for any future probe against production.
- **Reproducibility.** The laptop media workers run an older image (`media-processing-service:2baae052…-amd64`) that CD never updates, and they restarted once during the repeat run. Transcription is Groq-hosted (`whisper-large-v3-turbo`), so results depend on the network path from the homelab to Groq.

## Updated on 2026-12-12

The items under "Limitations" about the fault table, the metadata path, the transcription retries, the three reels and the laptop workers were followed up in `../20261212T0924Z-5c-fault/NOTES.md` (fault trials re-run on the fixed build, live metadata check, retry fix in PR #149, Groq vs Cloudflare comparison, orphan cleanup, laptop worker update).
