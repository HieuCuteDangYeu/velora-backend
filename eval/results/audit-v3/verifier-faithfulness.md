# Where the no-verifier faithfulness gap comes from (Goal 13B follow-up, saved files only, nothing rerun)

## 1. Pairs by what the verifier could have changed (3 replays x 234 cases = 702 pairs)

Mean faithfulness difference (no verifier minus full), item pairs scored on both: +0.0232 over 468 pairs.

| pair class | pairs | scored on both | mean difference | pairs with a non-zero difference | share of the summed gap |
|---|---|---|---|---|---|
| A  identical final text and citations | 506 | 293 | +0.0149 | 12 | 0.40 |
| B  identical final text, different citations | 3 | 2 | -0.2381 | 2 | -0.04 |
| C  different text, same finalization mode (the draft is an independent model sample) | 162 | 148 | +0.0285 | 13 | 0.39 |
| D  different text, different finalization mode | 25 | 24 | +0.0723 | 9 | 0.16 |
| E  the verifier rejected the full draft | 6 | 1 | +1.0000 | 1 | 0.09 |

## 2. Identical final text and citations, different judged faithfulness (class A)

Same retrieval, same text, same citations: the only thing that differs is the judge's call. Replay, case (last 4 digits), type, faithfulness full / no verifier, judge time (UTC) full / no verifier.

| replay | case | type | full | no verifier | judged (full) | judged (no verifier) |
|---|---|---|---|---|---|---|
| 1 | 0007 | MULTIMODAL_FACTS | 1.000 | 0.778 | 12-21T20:52 | 12-21T21:10 |
| 1 | 0202 | MULTIMODAL_FACTS | 1.000 | 0.875 | 12-21T20:57 | 12-21T21:15 |
| 2 | 0061 | MULTIMODAL_FACTS | 1.000 | 0.952 | 12-22T00:41 | 12-22T05:01 |
| 2 | 0124 | MULTIMODAL_FACTS | 0.794 | 0.714 | 12-22T00:44 | 12-22T05:02 |
| 3 | 0005 | SEMANTIC_FACTS | 0.533 | 0.600 | 12-22T05:10 | 12-22T06:38 |
| 3 | 0012 | QUOTE | 0.000 | 1.000 | 12-22T05:10 | 12-22T06:38 |
| 3 | 0061 | MULTIMODAL_FACTS | 0.857 | 1.000 | 12-22T05:11 | 12-22T06:40 |
| 3 | 0118 | QUOTE | 0.000 | 0.500 | 12-22T05:12 | 12-22T06:42 |
| 3 | 0124 | MULTIMODAL_FACTS | 0.794 | 0.926 | 12-22T05:13 | 12-22T06:42 |
| 3 | 0130 | QUOTE | 0.000 | 1.000 | 12-22T05:13 | 12-22T06:42 |
| 3 | 0189 | QUOTE | 0.000 | 1.000 | 12-22T05:14 | 12-22T06:44 |
| 3 | 0200 | QUOTE | 0.000 | 1.000 | 12-22T05:14 | 12-22T06:44 |

12 of 293 scored identical pairs differ; 8 in favour of no verifier, 4 in favour of full.

## 3. The gap by replay (video-level bootstrap, 2,000 resamples, seed 20261218; sign-flip 10,000; descriptive, not Holm-adjusted)

| replays | videos | difference [95% CI] | sign-flip p |
|---|---|---|---|
| 1, 2 and 3 | 60 | +0.0221 [+0.0077, +0.0394] | 0.0037 |
| 1 and 2 | 60 | +0.0119 [-0.0014, +0.0288] | 0.1383 |
| 3 only | 60 | +0.0439 [+0.0180, +0.0735] | 0.0014 |

## 4. Other comparisons with full, by replay (mean paired faithfulness difference, item pairs scored on both)

| configuration | replay 1 | replay 2 | replay 3 |
|---|---|---|---|
| no_verifier | +0.011 (n=157) | +0.015 (n=157) | +0.044 (n=154) |
| no_sufficiency_check | -0.108 (n=122) | -0.122 (n=117) | -0.055 (n=111) |
| transcript_only | -0.035 (n=46) | +0.000 (n=45) | +0.119 (n=44) |
| naive_rag | -0.395 (n=152) | -0.371 (n=147) | -0.400 (n=139) |

## 5. When each configuration of replay 3 was judged (UTC, 2026-12-22)

| configuration | first item | last item |
|---|---|---|
| full | 04:22:33 | 05:15:46 |
| naive_rag | 05:15:43 | 06:33:18 |
| no_sufficiency_check | 06:33:18 | 06:38:39 |
| no_verifier | 06:38:33 | 06:45:16 |
| transcript_only | 06:45:10 | 06:47:15 |

Items with faithfulness exactly 0 (answered): full replay 1: 10; full replay 2: 12; full replay 3: 11; no_verifier replay 1: 9; no_verifier replay 2: 9; no_verifier replay 3: 4.
