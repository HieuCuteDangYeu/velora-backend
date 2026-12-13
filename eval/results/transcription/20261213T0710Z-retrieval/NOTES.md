# Groq vs Cloudflare transcription: effect on RAG retrieval (2026-12-13)

Question: does the speech-to-text provider (Groq `whisper-large-v3-turbo` vs Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo`, same model family) change how well the reel index answers questions?

## Design

- Questions: `eval/rag/datasets/rag-diverse-v1.jsonl`, 181 reviewed rows over 17 videos (en 110, vi 20, ko 19, fr 15, ar 9, es 8). Gold is a time interval; a hit is a chunk/section of the gold reel that overlaps it.
- Each arm re-uploaded the same 17 videos as new private reels (titles `[IT:tr-...]`) through the production pipeline, with only the provider changed (`AI_TRANSCRIPTION_PROVIDER`, `INDEX_TRANSCRIPTION_PROVIDER`). Every arm reel was checked: status COMPLETED, every stored segment carries the arm's provider identity.
- Scopes: `reel` (search only the gold reel) and `mixed:4` (gold reel plus 4 other reels of the same arm). Stages: `retrieval` (before rerank) and `rerank`.
- Paired bootstrap (2000 resamples) over the 181 rows; per-group intervals from `eval/transcription/breakdown.cjs`.
- Files here: `ret-{cf,groq}-{reel,mixed4}.json` (raw eval output), `reel-map-{cloudflare,groq}.json`, `breakdown_*.csv`, `transcript_accuracy.csv`, `transcript_diagnostics.csv`, `{cloudflare,groq}.json` (stored transcript text).

## Result 1: overall retrieval is a tie

Difference = Groq minus Cloudflare; interval is the 95% paired bootstrap.

| scope | stage | MRR cf / groq | diff [CI] | recall@5 cf / groq | diff [CI] |
|---|---|---|---|---|---|
| reel | retrieval | 0.670 / 0.660 | -0.011 [-0.046, 0.025] | 0.807 / 0.801 | -0.006 [-0.050, 0.044] |
| reel | rerank | 0.645 / 0.639 | -0.006 [-0.042, 0.031] | 0.774 / 0.762 | -0.011 [-0.061, 0.039] |
| mixed:4 | retrieval | 0.562 / 0.560 | -0.002 [-0.035, 0.034] | 0.663 / 0.674 | +0.011 [-0.028, 0.050] |
| mixed:4 | rerank | 0.544 / 0.558 | +0.015 [-0.020, 0.050] | 0.646 / 0.652 | +0.006 [-0.039, 0.050] |

All eight intervals include zero. The reel-level metric (right video) is 1.0 for both arms at reel scope and within 0.03 at mixed:4.

## Result 2: Vietnamese is worse on Groq (the one cell that separates the arms)

Vietnamese, n = 20 rows from 3 videos.

| scope / stage | recall@5 cf / groq | diff [CI] | MRR diff [CI] |
|---|---|---|---|
| reel / rerank | 0.85 / 0.65 | -0.20 [-0.40, -0.05] | -0.159 [-0.298, -0.032] |
| reel / retrieval | 0.90 / 0.65 | -0.25 [-0.45, -0.05] | -0.106 [-0.260, 0.023] |
| mixed:4 / rerank | 0.65 / 0.55 | -0.10 [-0.25, 0.00] | -0.049 [-0.139, 0.037] |
| mixed:4 / retrieval | 0.70 / 0.50 | -0.20 [-0.40, -0.05] | -0.061 [-0.184, 0.040] |

Recall@5 is lower on Groq in all four configurations and the interval excludes zero in three. Caveats: 3 videos, 20 rows, and this is one of ~30 subgroup cells, so one interval excluding zero is expected by chance alone; the direction is consistent and has a transcript-level explanation below, which is why it is reported. English (n = 110) leans the other way (Groq recall@5 +0.03 to +0.05, intervals touch zero). Other languages have 8 to 19 rows and show nothing reliable.

## Result 3: the two providers fail differently

`transcript_diagnostics.csv` (share of repeated word 5-grams; share of short tokens with no vowel, which counts words whose diacritics were dropped):

- Groq drops Vietnamese diacritics in some segments. Sample from a Vietnamese video: `C c b theo d n Vi qu kh bu v chia c l xa s ph bi`. Short vowel-less tokens on the four Vietnamese-language videos: Groq 0.29, 0.18, 0.33, 0.18; Cloudflare 0.00, 0.09, 0.00, 0.01. English, Spanish and French videos show similar shares in both arms (0.00 to 0.13), so the effect is specific to Vietnamese. The cause was not investigated (provider response vs our adapter).
- Cloudflare falls into repetition loops on two short Vietnamese-language videos (a vlog and an interview with background music): 84% and 88% of 5-grams repeat (`Các bạn hãy đăng ký kênh để ủng hộ kênh của mình nhé` repeated to the end), and the transcript contains none of the spoken content. Groq: 0.07 and 0.00 on the same videos.
- Retrieval on the loop videos was not worse on Cloudflare (one of them scores higher than on Groq). A likely reason, not tested here, is that visual text, metadata and section summaries carry the answers when the transcript is useless; the benchmark therefore understates the cost of a loop.
- On the four manual reference captions (WER; word-level, character-level for Korean): FX3KAGdnKQk 0.074 vs 0.074, OdbOX7HtF9A 0.077 vs 0.051, lnhxWA9tLTw 0.089 vs 0.093, 8oL03cm1kMc (ko, CER) 0.108 vs 0.169, order Cloudflare vs Groq. Groq is better on one English video and worse on Korean; the others are equal. Four videos only.
- Edit distance between the two transcripts of the same video: 0.02 to 0.14 for the English, Spanish and French videos, and 0.13, 0.40 and 0.96 for the three Vietnamese-tagged videos (0.96 and 0.58 for the two short videos where one arm looped or dropped speech).

## Bugs found by this run (both fixed and live before the comparison reels were kept)

1. Cloudflare adapter: word tokens without a leading space (`-one`, `.com`, `,200`) were trimmed and became separate words, so index validation rejected the reel ("evidence outside the transcript") and five other reels carried the artefact. PR #153 (d45fa780) joins them. Reels that carried it were deleted and re-uploaded; the final Cloudflare arm has zero such tokens.
2. Merge tie-order: overlap copies that start together were ordered differently by the merge and by the section builders. PR #154 (67679ba0), `transcript-merge-v3`. It only changes the order of words with identical start time.
3. Projection reconcile re-opened DELETE tasks forever (PR #152, 272e7546), found in the earlier freshness run.

## Limitations

- One index per arm; no repeat uploads, so vision/summarisation noise between two indexes of the same arm is not measured. The tie result cannot be separated from that noise; the Vietnamese effect is the only difference larger than it plausibly is, and that is not tested either.
- Cloudflare reels: 12 indexed with `transcript-merge-v2`, 5 with v3; all Groq reels used v3. The change only affects ordering within equal start times.
- 17 videos, 6 languages; per-language cells are small (8 to 20 rows beyond English).
- The Cloudflare arm ran with the glued-token fix; Groq ran after the homelab was switched back with identical indexer images (67679ba0) and ai-service image (d45fa780).
- Latency and cost are not part of this comparison. Freshness (earlier run, NOTES.md section 7 of the 5c results) was a tie.

## State after the run

- All 42 test reels (25 Cloudflare arm incl. failed and glued-token ones, 17 Groq arm) were deleted with `eval/streaming/cleanup.cjs --prefix '[IT:tr-' --tag bench-diverse-v1 --r2-env <file> --apply`: Reel rows, index rows, Qdrant points (projection DELETE tasks completed), HLS and source objects in R2. Checked afterwards: no `[IT:tr-` reel in the content DB, 49 older `bench-diverse-v1` reels untouched, no open projection task, both of my dead-letter messages (failed uploads) purged from `reel_index_long_dlq`. One unrelated message (a 3 December "Pet Chat Group" reel) remains in `reel_index_short_dlq`.
- Production transcription provider after the experiment: Groq (env restored from the backup taken before the Cloudflare switch; ai-service image d45fa780, indexers 67679ba0). Cloudflare stays available through `AI_TRANSCRIPTION_PROVIDER=cloudflare` + `INDEX_TRANSCRIPTION_PROVIDER=cloudflare`.
- The eval cannot be re-run on these reels (deleted); the raw per-case results and stored transcripts are in this folder.
