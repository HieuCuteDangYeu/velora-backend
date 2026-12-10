# Goal 5: streaming experiment, results and limits

Run window 2026-12-10 03:08 to 10:08 UTC (production freshness run). Code commit in `manifest.json`
(`dirtyTree` is true only because this results folder was uncommitted when the manifest was written).
Per-item logs: archive outside the repo, sha256 in `manifest.json`.

## Freshness (production, one reel at a time, 30 CC BY test reels, title prefix `[paper-test]`)

Time zero is `Reel.createdAt` (upload finished, reel record created). Searchable is the first probe tick that sees
active index documents. Every timestamp comes from DB rows, outbox rows or the probe stream.

| Group | Reels | Indexed | Index failed | Playable p50 / p95 / max (s) | Searchable p50 / p95 / max (s) |
|---|---|---|---|---|---|
| 100 s clips (short media lane) | 10 | 10 | 0 | 61.8 / 75.9 / 80.6 | 154.3 / 171.4 / 173.7 |
| 5-9 min clips (long media lane) | 10 | 7 | 3 | 177.7 / 299.8 / 345.6 | 383.9 / 932.3 / 1104.2 |
| Short total (<10 min) | 20 | 17 | 3 | 75.3 / 249.0 / 345.6 | 168.6 / 645.9 / 1104.2 |
| Long talks (10-45 min) | 10 | 0 | 10 | 409.9 / 1274.8 / 1296.7 | none: no long talk became searchable |

Throughput, one reel at a time: 24.1 reels/hour for 100 s clips, 7.6 for 5-9 min clips, 12.7 across the 17 reels that
finished. There is no throughput for long talks.

**Main finding: indexing failed for 13 of 30 reels, all of them on the long media lane** (3 of 10 clips of 5-9 min,
10 of 10 talks of 10-45 min). Each failed after transcription and frame description, with the stored error text
`[object Object]` and "exhausted retries on reel_index_long_jobs". I did not find the cause. A read-only look at the long-lane indexer log shows the same pattern on every retry of every failed job: the visual frame analysis finishes (second and third tries use the cache), and the job fails 8 to 10 s later with `[object Object]`. The `IndexingAttempt.lastError` column holds that literal text, so the real error is not stored anywhere I can read. Finding it needs the error to be stringified in `ProcessReelIndexJobUseCase`, which means a code change on production, or a side run of the long-lane pipeline on the isolated stack. I did neither. Code reading narrows the log message only: `apps/reel-indexing-service/src/application/use-cases/process-reel-index-job.use-case.ts:69` prints `String(error)` for anything that is not an `Error`, so the workflow throws a plain object there (likely from the graph layer). The smallest diagnostic change is a `JSON.stringify` fallback in that line. Production logs show the
embedding service answering normally and only non-fatal quality-review timeouts. The failure text is useless because
the error object is logged without being stringified. This is reported as measured, not explained. All 13 stay
playable. Because no long talk became searchable, there is no long-talk time-to-searchable and the CDF shows only
the playable curve for them. This freshness result is for this deployment on this day; it is not a claim about the
design.

Stage shares for indexed short reels (mean 283.6 s): media queue 24.6 %, media processing 15.2 %, transcribe and
frames 29.3 %, embedding 26.4 %, persist and gates 1.3 %, projection to Qdrant 0.7 %, activation 2.5 %. Index queue
wait was 0.0 %. The long talks spent a mean 845.9 s before failing (media queue 46.0 %, processing 24.9 %,
transcribe and frames 29.0 %).

Content status vs what readers can see: the content service marks a reel index-complete 7.0 to 14.6 s (median 8.8 s,
17 reels) before the first active documents become visible to a reader. That is a lag, not a violation: readers see
nothing until activation.

## Consistency probe

115,587 probes across all 30 reels (24,300 on the indexed ones), 0 violations, 0 unstable snapshots. Failed reels were
never partly searchable. Limit: on production the probe reads the four reader-visible PostgreSQL tables and the ready
projection in one statement every 200 ms over ssh. It cannot check Qdrant, because production Qdrant is not reachable
from the laptop. The "Qdrant hit without PostgreSQL row" and "active points missing" checks ran only on the isolated stack.

## Fault injection (isolated stack on the laptop, `eval/streaming/stack.compose.yml`)

See `fault_scenarios.csv` and `fault_trials.jsonl`. Production was never touched. After each trial the existing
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

`cleanup.json`: 30 of 30 reels matched the title prefix, tag and owner; API delete returned 200 for all, `index.delete_reel`
was sent for each, all 30 source files in R2 were deleted by exact key, and nothing was left in PostgreSQL (rows,
attempts, documents, live projections, open tasks). A read-only R2 listing of `reels/<reelId>/` found no objects for any of the
30. A read-only exact count in production Qdrant (collection `velora_reel_bge_m3_1024_v1`, filter on the indexed `reelId` payload key, run inside the indexer container) found 0 points for all 30 reels. Four HLS master URLs (long talks) still answered 200 on the CDN right after deletion although their origin
objects are gone; that is edge cache, so `allClean` in the file is false while `allCleanOrigin` is true. The isolated
stack was removed (containers, volume, network, RabbitMQ image). The Qdrant image is shared with another local stack and was kept.
The downloaded videos (2.0 GB, outside the repo) were kept so the run can be repeated; `videos.cjs` fetches them again.

One leftover: my count script `/tmp/qcount.js` stays inside the production indexer container (removing it was not permitted; it is a few hundred bytes and is lost at the next container recreate). It was removed from the homelab host.

## Update: root cause of the long-lane failures (re-run, same day)

With the user's go-ahead ("change the prod"), `reel-indexing-long-service` was redeployed from the running image
`9d01db23` with two lines patched so a thrown non-Error is logged and stored in full (source commit 5e13ac73; image
`velora-reel-indexing-qdrant:9d01db23-errlog`; pin backup `index-rollout.yml.bak-9d01db23-errlog-*`). The 15-minute
talk was uploaded again and failed the same way, now with the real error:

`{ statusCode: 500, message: 'Structured completion timed out (model=gemma4:e2b-it-qat, timeoutMs=8000)' }`

The AI service log shows it is the `METADATA_EXTRACTION` role: 8,006-8,012 ms against a configured 8,000 ms on all
three tries. `AI_METADATA_EXTRACTION_TIMEOUT_MS` is not set on `ai-service`, so the code default of 8 s applies
(`ai-application-config.adapter.ts`), and the failure of this optional title/tag step fails the whole index job. The
model runs on a laptop reached over a tunnel. It was confirmed for this one talk; the 13 earlier failures show the
same timing pattern but their error text was not kept.

The re-run's test reel was deleted again (cleanup output in the re-run folder). Its Qdrant-side probe saw no points at
any time, but did not print its tick count because the ssh session was closed on it.
