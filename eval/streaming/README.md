# streaming: freshness, consistency and fault experiments (Goal 5, design notes)

Status: design only. Nothing has been uploaded, probed or injected yet. Branch `paper/streaming`, from `paper/gen-ablation-2`; `node eval/freeze.cjs --check` passes.

## Where every timestamp comes from (all DB rows, none guessed)
| Stage | Source |
|---|---|
| upload done | `content-service` `Reel.createdAt` (publish accepted) and the media upload completion in the client log |
| playable (HLS ready) | `Reel.processingCompletedAt` with `mediaStatus` READY and `hlsMasterKey` set; the playlist is fetched to confirm it |
| transcribed | max `AudioSegmentCheckpoint.updatedAt` per `indexAttemptId` where status is complete |
| frames described | max `ReelVisualScene.createdAt` per reel and attempt |
| embedded | `LangGraphCheckpoint.createdAt` of the checkpoint whose stage is `EMBEDDING` (reel-indexing-service) |
| projected to Qdrant | `VectorProjection.readyAt` (`publicationPhase` STAGED, then ACTIVATED, FINALIZED) |
| index active | `Reel.indexCompletedAt` / `indexStatus` and the active `VectorProjection` (not revoked) |
Open check before the first run: confirm each column above carries a usable timestamp on a real attempt. If one does not, the stage is reported as not measurable and not estimated.

## Consistency invariant being probed
Readers see only a `VectorProjection` that is `revoked = false` and `readyAt` set, at the reel's current `VectorReelState.generation`. A violation is: some but not all of the manifest's `pointCount` points visible; points from two `indexAttemptId` values at once; a Qdrant hit with no PostgreSQL row. The existing read-only audit is `scripts/ops/reel-qdrant-audit.cjs` (payload fields `kind`, `reelId`, `indexAttemptId`, `projectionGeneration`, `manifestHash`); it is the parity check for the fault trials.

## HLS seek accuracy
113 `full`-config citations in the Goal 4b archive carry `reelId` and `startTime`. The playlist for each reel gives segment boundaries (`segmentSeconds` is set by the HLS profile in `media-processing-service`); playback after a seek starts at the segment boundary at or before the cited start. Offsets are computed from playlists only; no held-out text is stored.

## Decisions pending from the owner
1. Freshness uploads through the production upload API need a dedicated `[paper-test]` account. Asked, not yet answered.
2. Fault trials run on an isolated side stack on the laptop, not on the homelab. Asked, not yet confirmed.
