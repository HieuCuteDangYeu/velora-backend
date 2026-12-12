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

## 7. Not done yet

- **Freshness re-run on the fixed build** (about 7 to 9 h, writes `[paper-test]` reels to production): not started, needs approval. Without it the retry fix is covered by unit tests only, not re-measured.
- **Provider switch in production** (Cloudflare): not done, needs approval.
- **Live rollback drill**: not done. The two real rollbacks above are evidence about the controller (they ran, restored the same image ids, and reported "failed" even though the stack stayed healthy), not a drill of the Qdrant-overlay rollback fix.
- **Node-2 rollout** after it returns.
