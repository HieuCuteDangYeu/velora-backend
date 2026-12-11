# Goal 5: streaming experiment, results and limits

Run window 2026-12-10 03:08 to 10:08 UTC (production freshness run). Code commit in `manifest.json`
(`dirtyTree` is true only because this results folder was uncommitted when the manifest was written).
Per-item logs: archive outside the repo, sha256 in `manifest.json`.

## Read this first: long talks needed two production fixes, and one still fails

Status 2026-12-11: the fixes are on `master` (PR #146) but not deployed; production runs the hand patches.

The first run (30 reels) could not index any of its 10 long talks, nor 3 of its 10 clips of 5-9 minutes. Its tables below
are kept as measured. After two production changes (`manifest.json`, `productionChanges`), every failed video was run
again, plus one new 53-minute talk.

| After the fixes | Indexed | Playable p50 / p95 / max (s) | Searchable p50 / p95 / max (s) | Reels/hour |
|---|---|---|---|---|
| Long talks, 15-53 min (11) | 10 | 231 / 1114 / 1281 | 1462 / 2611 / 3062 | 2.4 |
| 5-9 min clips that had failed (3) | 3 | 111 / 143 / 147 | 290 / 342 / 347 | 12.3 |

- **These times leave out failed attempts.** Long talks: 14 attempts, 4 failed. Three failed while sending audio to Groq
  (`fetch failed`) and succeeded on a second upload. One, the 39-minute talk, failed on the metadata call at the new
  60 s limit and was not tried again. The three clips succeeded first time. The diagnostic re-run and one aborted run
  (both before the working fix) are not counted.
- **The 60 s limit is not enough for every long talk.** One talk sends many metadata calls at once and the local model
  serves them one at a time, so each waits behind the others (seen: 20, 23, 26, 29, 31, 34, 42 s, then over 60 s). The
  limit includes that waiting. Running the calls one at a time, or not failing the job on this optional step, would
  address it; neither was done.
- **A hidden fallback delay.** When the media worker's inline evidence step fails, a delayed outbox event should start the
  evidence job 10 minutes later. The content service only dispatches when a new event is created, plus a sweep every 60
  minutes, so on a quiet system it can wait up to an hour. The 18-minute talk waited about 45 minutes. Its 3062 s is the
  maximum above and adds about 280 s to the long talks' mean "media evidence and index wait" in the stacked bar. Without
  that talk: searchable p50 1252 s, max 2060 s.
- "Long" here is 15 to 53 minutes (the brief asked for 10 to 60).
- **Playable times were corrected in every run.** `Reel.processingCompletedAt` is rewritten when the evidence step ends.
  Playable now comes from the media-completion transaction's outbox event, which matched the client's first sight of
  the finished media within 0.1 to 1.1 s on the 42 reels checked (`playable.json` per run, `fix_playable.py`). Where the
  row's start time was rewritten too, media queue and processing are shown together as processing.

**Consistency probe, all runs:** 255,019 SQL-side probes on production, 0 violations, and 37,567 Qdrant-side ticks inside the
indexer container (Qdrant first, then PostgreSQL), 0 points without a matching projection row. Up to 181 points seen.

Qdrant-side coverage: the first run had none. Its 17 indexed reels were therefore uploaded again (run `20261210T200205Z`),
with a Qdrant tick about every 209 ms. One probe there died after its first tick, so that clip was run once more
(`20261210T213853Z`). Every video that was ever indexed now has a Qdrant-side check on at least one of its indexing runs; the
first run's own indexing was never checked on that side. Earlier re-runs ticked about once a second, and one talk's
tick count was lost.

Repeat of the 17 (same files, same pipeline except the 60 s limit and the indexer's error logging), p50 / p95 / max in
seconds (`table_repeat.csv`):

| Set | Indexed | Playable | Searchable |
|---|---|---|---|
| 100 s clips | 10 of 10 | 40 / 59 / 60 | 153 / 175 / 176 |
| 5-9 min clips | 7 of 7 | 148 / 255 / 280 | 326 / 464 / 502 |

The 39-minute talk was tried again in that run and failed again, differently: the title and tag answer hit the 512-token
cap and was cut off (`STRUCTURED_COMPLETION_TRUNCATED`). So this one optional step has now failed jobs in two ways after
the fix (time limit, truncation).

All test reels from every run are deleted. See **Cleanup** below: the first storage check was wrong and was corrected.

Tables: `table_rerun.csv` (every attempt), `table_rerun_summary.csv`.

## Short vs long on the same pipeline (use this comparison)

`fig_cdf_time_to_searchable_after_fix.png` and `table_after_fix.csv` (`eval/streaming/after_fix.py`). Both groups ran after
the two fixes. Short is the 17 clips uploaded again plus the 3 that had failed; long is every re-run of a long talk.

| Group | Indexed | Attempts (failed) | Playable p50 / p95 / max (s) | Searchable p50 / p95 / max (s) | Reels/hour |
|---|---|---|---|---|---|
| Short (<10 min) | 20 of 20 | 20 (0) | 59 / 200 / 280 | 175 / 383 / 502 | 15.7 |
| Long (15-53 min) | 10 of 11 | 14 (4) | 231 / 1114 / 1281 | 1462 / 2611 / 3062 | 2.4 |

The 39-minute talk was tried once more afterwards and failed; that fifth failure is not in the attempt count above.
`fig_cdf_time_to_searchable.png` and the tables below keep the first run as measured, before the fixes.

## Freshness (production, one reel at a time, 30 CC BY test reels, title prefix `[paper-test]`)

Time zero is `Reel.createdAt` (upload finished, reel record created). Searchable is the first probe tick that sees
active index documents. Every timestamp comes from DB rows, outbox rows or the probe stream.

| Group | Reels | Indexed | Index failed | Playable p50 / p95 / max (s) | Searchable p50 / p95 / max (s) |
|---|---|---|---|---|---|
| 100 s clips (short media lane) | 10 | 10 | 0 | 38.2 / 51.4 / 56.5 | 154.3 / 171.4 / 173.7 |
| 5-9 min clips (long media lane) | 10 | 7 | 3 | 133.7 / 222.2 / 264.1 | 383.9 / 932.3 / 1104.2 |
| Short total (<10 min) | 20 | 17 | 3 | 50.8 / 175.6 / 264.1 | 168.6 / 645.9 / 1104.2 |
| Long talks (10-45 min) | 10 | 0 | 10 | 195.7 / 968.1 / 986.9 | none: no long talk became searchable |

Throughput, one reel at a time: 24.1 reels/hour for 100 s clips, 7.6 for 5-9 min clips, 12.7 across the 17 reels that
finished. There is no throughput for long talks.

**Main finding of the first run: indexing failed for 13 of 30 reels, all on the long media lane** (3 of 10 clips of 5-9 min,
10 of 10 talks of 10-45 min). Each failed after transcription and frame description with the stored text `[object Object]`.
The cause was found afterwards (below): the metadata call's 8 s limit. All 13 stayed playable.

Stage shares for indexed short reels (mean 283.6 s): media queue 24.6 %, media processing 2.4 %, media evidence and index
wait 12.8 %, transcribe and frames 29.3 %, embedding 26.4 %, persist and gates 1.3 %, projection to Qdrant 0.7 %,
activation 2.5 %. The long talks spent a mean 845.9 s before failing (media queue 46.0 %, processing 2.7 %, evidence and
index wait 22.2 %, transcribe and frames 29.0 %).

Content status vs what readers can see: the content service marks a reel index-complete 7.0 to 14.6 s (median 8.8 s,
17 reels) before the first active documents become visible to a reader. That is a lag, not a violation: readers see
nothing until activation.

## Consistency probe

115,587 probes across all 30 reels (24,300 on the indexed ones), 0 violations, 0 unstable snapshots. Failed reels were
never partly searchable. Limit: on production the probe reads the four reader-visible PostgreSQL tables and the ready
projection in one statement every 200 ms over ssh. It cannot check Qdrant, because production Qdrant is not reachable
from the laptop. The "Qdrant hit without PostgreSQL row" and "active points missing" checks ran only on the isolated stack.

## Fault injection (isolated stack on the laptop, `eval/streaming/stack.compose.yml`)

See `fault_scenarios.csv` and `fault_trials.jsonl`. No fault was injected on production. After each trial the existing
`staleReady` and `orphanReport` audit functions ran against the isolated PostgreSQL and Qdrant.

| Scenario | Trials | Probe violations | Divergence after recovery | Time to recover (p50 / max) |
|---|---|---|---|---|
| baseline (no fault) | 5 | 0 | 0 | 1.7 / 11.8 s to searchable |
| kill worker mid-projection | 5 | 0 | 0 | 124.5 / 124.6 s |
| kill worker mid-persist | 5 | 0 | 0 | 7.6 / 7.8 s |
| duplicate delivery (3 copies of one job) | 17 | 0 | 0 | 11.4 / 262.4 s to searchable |
| restart Qdrant during projection | 5 | 0 | 0 | 16.4 / 128.8 s |
| control (planted defects) | 1 | detected | n/a | n/a |

What this does and does not show:
- The harness runs the real persistence, commit and projection code (`PrismaSemanticIndexRepository`,
  `PrismaVectorProjectionRepository`, `CommitSemanticCandidateUseCase`, `VectorProjectionWorker`, the Qdrant adapter)
  but consumes RabbitMQ with its own small consumer, not the NestJS controller. Controller-level retry behaviour
  (for example the long-lane retry cap seen on production) is not exercised.
- Kill mid-projection: the job message is already acknowledged, so recovery is bounded by the 120 s projection-task
  lease. The 124.5 s recovery is that lease plus a replacement worker start. Two of five replacement workers died at
  startup with "Qdrant collection is not ready or compatible" and were restarted by the harness.
- Kill mid-persist: the message is redelivered and finishes in about 8 s. This is the closest match to "kill mid-job".
- Duplicate delivery: always exactly one completion and a single finalized generation. Times split into two groups:
  six trials at 6 to 7 s, and six at 67 to 262 s. The slow ones retried the second generation's projection task with
  backoff 6 to 8 times before publishing. A first pass of five duplicate trials used a 120 s window and several did
  not settle in time; those were rerun with a 400 s window and are kept in `fault_trials.jsonl` labelled by pass, but
  excluded from the table. The table row combines the 5 trials of the first rerun and 12 of the second.
- Qdrant restart: reproduced on the isolated container only (all 5 trials landed mid-projection). The restart is of
  our own container, not the production one. One probe was unstable (snapshot changed while being read) and is reported
  separately.
- The probe was validated with a control trial that plants a missing point, an orphan point and partial tables; it flags them.

## HLS seek accuracy

50 citations from Goal 4 full-config answers, no held-out text committed. Playback starts at the segment boundary at or
before the cited start. Offset min 0, p50 0.48 s, p95 1.90 s, max 1.94 s, mean 0.74 s, 40 % over 1 s. Segment duration is 2 s
for every sampled reel. The sample is short-lane reels only, so 4 s segments (long lane) are not measured. The offset
is the worst case: players that seek to the next keyframe would differ.

## Choices and caveats

- Videos: media.ccc.de talks whose own mp4 metadata carries CC BY 4.0 (checked per file). Short groups are stream-copied
  clips of those talks. Sizes: 10 clips of 100 s, 10 of 300 to 540 s, 10 talks of 10 to 45 min. The long talks stop at 45
  min, not the 60 min in the brief. The 5-9 min clips are routed to the long media lane (the short lane takes at most 180 s), which
  matters for reading the short rows.
- The production run used the seeded admin account as the test user. All reels were private with tag `paper-test`.
- Production vision and transcription quotas were used (cost not measured).

## Cleanup

**Correction.** Earlier versions of these notes said storage held nothing for the test reels. That was wrong. The check listed
`reels/<reelId>/`, but an upload's renditions, thumbnail, transcription audio and frames sit under the media key without its
extension (`reels/<userId>/<fileId>/`). 18,023 objects (11.6 GB for the 14 reels first listed) from 15 test reels were still
there. They were deleted on 2026-12-11 with `cleanup.cjs --sweep-storage` (`storage_sweep.json`), which now also removes the
media folder during a normal cleanup. The `r2PrefixCheck` entries in the `cleanup.json` files are annotated.

State after that, checked for all 68 test reel ids (67 deleted through the API with a cleanup record, 1 from an aborted run
whose record was lost and which was verified absent):

- Content database: no `Reel` row, no title starting `[paper-test]`.
- Indexing database: no documents, chunks, sections, scenes, attempts or checkpoints found by reel or attempt id.
- Qdrant (production collection): 0 points for the 68 ids.
- Storage: 0 objects under `reels/<reelId>/`, under each media folder, at each source key and under each semantic-bundle
  prefix. No other upload folder written in the test window remains under the test account. A CDN edge may still serve a
  cached copy until it expires.

**What is left**, on purpose or not removable per reel:

- Bookkeeping rows the application keeps for deleted reels: content `OutboxEvent` 204 and `ReelMediaAttemptLease` 68;
  indexing `VectorReelState` 68, `VectorProjectionTask` 96, `VectorProjection` 48 (revoked), `ReelIndexQualityReview` 11.
- 19 messages in `reel_index_long_dlq` from failed test jobs (not purged).
- The frame-analysis cache (`reel-indexing/visual-analysis-cache/`) is keyed by content, not by reel. 1,648 objects (0.8 MB)
  were written during the test window, possibly including other work, and were not deleted.
- The Aiven user and AI databases were not checked.

The side stack ran only on the laptop: containers, volume and network removed; the RabbitMQ (252 MB) and Postgres 18
(about 450 MB) images it pulled were removed; the Qdrant image existed before. Volume size was not measured.

## Production changes and incidents

No fault was injected on any production component. Production was changed, each time with the owner's approval: hand patches
to `ai-service` and the long indexer, one `.env` line, and on 2026-12-11 the merge of PR #146 (`fb0d1cd6`) to `master`.

That release **failed and was not deployed**. The deploy's smoke check needs every `node-exporter` target up, and
`homelab-2` had been offline since 2026-12-09. The automatic rollback restored the previous images but recreated both
indexers without the Qdrant overlay, so indexing could not reach Qdrant for about 5 minutes (no jobs were queued; dead-letter
counts did not change). The overlay was re-applied. Any further release will fail the same way while `homelab-2` is offline.

## Root cause of the first run's long-lane failures

With the user's go-ahead, `reel-indexing-long-service` was redeployed from its running image with the failure text kept
(commit 5e13ac73). The 15-minute talk then showed:

`{ statusCode: 500, message: 'Structured completion timed out (model=gemma4:e2b-it-qat, timeoutMs=8000)' }`

It is the `METADATA_EXTRACTION` role (8,006-8,012 ms against 8,000 ms). That role had **no** timeout variable in
`ai-application-config.adapter.ts`, so it was fixed at 8 s, and the failure of this optional title and tag step failed the
whole index job. A first `.env` line had no effect for that reason (my mistake: I proposed it without checking the
mapping). The fix maps `AI_METADATA_EXTRACTION_TIMEOUT_MS` (commit 0b236dee) and `.env` sets it to 60000.

**What is still on production and not on `master`:** both images are hand-patched. The next CD deploy of `ai-service`
replaces its image and the 8 s limit comes back until commit 0b236dee is merged. The indexer pin stays until someone moves
it. Rollback commands are in `manifest.json`.
