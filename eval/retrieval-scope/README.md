# retrieval-scope: what competing reels cost the retrieval stage

Offline re-analysis of two saved raw runs of `eval/rag/diverse-live-eval.cjs` (`.benchmarks/diverse-run6-{reel,whole}.json`,
2026-11-22, same case file, `reel-index-v2`, search limit 30, rerank top 12). No model, index or network is touched.

Only the 19 **dev** videos (170 questions) are analysed; the 94 held-out rows are dropped before any statistic is computed.
Intervals are 95% cluster-bootstrap over videos (5,000 draws, seed 20261207).

```sh
node eval/retrieval-scope/analyze.cjs --reel .benchmarks/diverse-run6-reel.json --whole .benchmarks/diverse-run6-whole.json
node eval/lib/check-run.cjs eval/results/retrieval-scope/<timestamp>
node --test eval/retrieval-scope/
```

Result: `eval/results/retrieval-scope/20261207T044210Z/` (`manifest.json`, `summary.json`, `items/`). Add `--resume <dir>` to continue a run.

## Dev results (170 questions, 19 videos)

| Metric | Gold reel only | Whole index | Paired difference |
|---|---|---|---|
| MRR | 0.620 [0.563, 0.677] | 0.472 [0.412, 0.530] | -0.148 [-0.208, -0.097] |
| Recall@5 (right moment) | 0.776 [0.726, 0.831] | 0.600 [0.548, 0.646] | -0.177 [-0.250, -0.112] |
| Right reel in top 5 | 1 (by construction) | 0.659 [0.601, 0.714] | -0.341 |

Whole-index questions that miss at recall@5: **34.1% [28.7, 39.9] land on the wrong reel**, only **5.9% [2.8, 9.2] find the right reel
but the wrong moment**. The loss from competing reels is overwhelmingly reel identification, not moment localisation.

| Question type | n | Recall@5 reel-scoped | Recall@5 whole | Wrong reel (whole) |
|---|---|---|---|---|
| detail | 94 | 0.926 | 0.904 | 0.032 |
| chapter | 23 | 0.957 | 0.696 | 0.304 |
| opening | 19 | 0.526 | 0.053 | 0.842 |
| timestamp | 34 | 0.382 | 0.000 | 0.941 |

## Caveats

- Opening and timestamp questions ("first thing said", "what is said at 3:33") carry no content words, so plain retrieval cannot
  find the video. A previous note says production serves them through dedicated paths; that was not re-verified here, so read
  those two rows as "plain retrieval cannot do this", not as product quality.
- The saved runs came from the live homelab index on 2026-11-22. The index has changed since (more reels, reindexes); this is
  not a measurement of today's system.
- `rag-diverse-v1.jsonl` in the repo no longer matches the case file of these runs (sha `9e7fcd85...` in the run meta). The
  run files, not the dataset file, are the recorded input; their sha256 are in the manifest.
- Only dev videos: 19 videos, bands 3 to 120 min. The under-3-min band has 5 questions on 1 video (marked indicative in `summary.json`).
- The manifest lists no model ids because this experiment called none; the saved runs record `indexVersions` only.
