# streaming: freshness, consistency, fault and seek experiments (Goal 5)

Results and limits: `eval/results/streaming/20261210T025923Z/NOTES.md`. Branch `paper/streaming`, from `paper/gen-ablation-2`.

| Script | What it does |
|---|---|
| `videos.cjs` | picks and downloads the CC BY test videos |
| `freshness.cjs` | uploads one test reel at a time through the production API, probing PostgreSQL every 200 ms |
| `qdrant-probe.cjs` | Qdrant-then-PostgreSQL probe, run inside the indexer container |
| `fault.cjs`, `worker.cjs`, `stack.compose.yml` | fault trials on an isolated stack (laptop only, loopback ports) |
| `seek.cjs`, `seek_fig.py` | HLS seek offsets for the `full`-config citations (no held-out text is stored) |
| `report.py`, `fix_playable.py`, `after_fix.py`, `summarize.cjs`, `assemble.cjs` | tables, figures, manifest |
| `cleanup.cjs` | deletes the `[paper-test]` reels and their storage; dry run unless `--apply`; `--sweep-storage` for leftovers |

Timestamps come from database rows. "Playable" is the `createdAt` of the media-completion outbox event, not
`Reel.processingCompletedAt`, which a later step rewrites (`fix_playable.py`). "Searchable" is the first probe tick that sees
active documents.

Tests: `node eval/streaming/{seek,summarize,cleanup}.test.cjs`.
