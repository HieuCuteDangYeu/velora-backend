# Pre-registration: held-out test set v3 (Goal 13A)

Written and committed **before any video is chosen**. This file is not edited after step 2 (selection) starts. Anything that has to change later is
appended to `eval/dataset-v2/DEVIATIONS.md` with the date, the reason and what had been seen when the change was made.

Branch `paper/dataset-v2`, from `paper/results-v2` (e9d0a2ff). Prompts, Judge v2.4, models and retrieval settings stay frozen at tag `paper-freeze-20261209`
(`node eval/freeze.cjs --check` must pass at the end of every step). No production configuration changes. Held-out text (transcripts, questions, references,
nuggets) lives in `.benchmarks/` and never in git; git gets ids, hashes and counts.

## 1. Targets

"Held-out" means a video that no prompt, setting, threshold or model choice was tuned on. Every new video is held out. Unit of analysis everywhere: the **video**.

| id | claim | target |
|---|---|---|
| T1 freshness | every new video becomes playable; short reels (<= 180 s) have median time to playable <= 60 s and p90 time to searchable <= 300 s; no reader-visible consistency violation | all of: 100% playable; median playable <= 60 s; p90 searchable <= 300 s; 0 violations |
| T2 retrieval | Recall@5 within one reel >= 0.85 on held-out videos; the paired-MRR design is sensitive enough | Recall@5 (reel scope) >= 0.85; MDE for paired MRR <= 0.05 |
| T3 answers | answers are faithful, correct and decline when they should | faithfulness >= 0.95; combined >= 0.80; unanswerable questions declined >= 95% |
| T4 user experience | one user on the production path | median time to first answer text <= 15 s; median time to final answer <= 30 s; first citation overlaps the gold moment in >= 70% of answerable questions |

### Definitions (all fixed here)

- **T1.** Time zero is the moment the upload request is sent by the harness (`eval/streaming/freshness.cjs`); *playable* is the `createdAt` of the media-completion
  outbox event; *searchable* is the first 200 ms probe tick that sees active documents (definitions of `eval/streaming/README.md`). A video that never becomes playable
  counts as a failure and is never replaced after upload. Short = duration <= 180 s (the short media lane). *Consistency violation* = any probe tick on which a reader would
  see a state `eval/streaming/freshness.cjs` calls a violation: `mixes_attempts` (active rows of more than one indexing attempt), `partial_<table>` (an active table with fewer rows
  than its final count) or `active_without_ready_projection` (active documents with no ready vector projection). Ingestion is one upload at a time.
- **T2.** Recall@5 within one reel: a question is a hit when one of the top 5 returned chunks of the question's own reel has a *lenient hit* with the gold interval (same reel,
  overlap >= min(5 s, 30% of the gold length)). Retrieval is the production pipeline at the frozen settings, scope = the question's reel (the `full` configuration of run b).
  Only REVIEWED rows whose verdict is "answered" are used. Per-video Recall@5 is the mean over its rows; the headline is the **mean of per-video values over videos with at
  least 5 rows**; the pooled per-question value is reported beside it.
  *MDE for paired MRR:* `mde_clusters(0.1144, k)` (`eval/stats/velora_stats_ext.py`, alpha 0.05 two-sided, power 0.8), where 0.1144 is the largest between-video SD of a
  within-reel paired-MRR contrast in the saved data (`no_reranker`, 22 videos, `eval/results/stats-9a/20261214T224126Z/power.csv`) and k is the number of videos with at
  least 5 rows. The design needs k >= 43 for MDE <= 0.05; this is checked on the dataset (step 4), not on results.
- **T3.** Measured with the Goal 4b / Goal 12 fixture replay (`eval/gen_ablation`, configuration `full`, ANSWER = the production model) and Judge v2.4 with the frozen nugget
  prompt; faithfulness = supported claims / claims; combined = the Goal 12 combined score (faithfulness and nugget recall); *declined* = the answer abstains on an
  unanswerable question (`ABSTENTION` cases). A refusal on an answerable question counts 0 on combined (as in `score.cjs`).
- **T4.** The production chat API, one authenticated user, one question at a time, a fresh conversation per question, the questions drawn at random (seed 20261218) from the answerable
  cases of the primary test set (at least 100; fewer only if fewer exist). *First answer text* = first streamed content chunk received by the client; *final* = end of the stream.
  *First citation* = the first citation in the order the answer lists them; it overlaps the gold moment by the lenient rule above.

### Decision rule (applies to every target)

For each target value the report gives the point estimate and the 95% video-level bootstrap interval (below). The target is **met and confirmed** when the point estimate and
the relevant interval bound (lower for >= targets, upper for <= targets) both satisfy it; **met, not confirmed** when only the point estimate does; **not met** otherwise.
A target made of several parts is met only when every part is met. Percentile targets (p90) use the order statistic over videos with the bootstrap interval.
Known limit, accepted in advance: with the minimum 40 unanswerable questions even 40 of 40 declined has a Wilson lower bound of 0.91, so "declined >= 95%" can be *met* but
cannot be *confirmed* below about 75 questions. The report says so rather than relaxing the rule.

## 2. Test sets

- **Primary test set** = the old held-out videos plus all new videos.
  - Retrieval: the 12 held-out videos of `rag-diverse-v1.jsonl` (`split = heldout`, 120 REVIEWED rows, never read by any tuning) plus the new videos.
  - Answers: the 68 held-out content cases (25 videos) and 24 abstention cases of Goal 4b plus the new cases.
  - Freshness: new videos only (the old 5c reels are not a held-out set); the old values are context.
- **Replication** = the new videos alone, reported next to the primary result. A target is claimed on the primary set; if new-only and primary disagree about met / not met,
  both are stated and the new-only result is the one called a replication success or failure.
- Old data are never moved, relabelled or re-split. Old dev videos are not used.

## 3. Analysis plan

As in `eval/stats` (`velora_stats.py`, `velora_stats_ext.py`), nothing new:

- **Intervals:** cluster bootstrap over videos, 2,000 resamples, seed 20261218, percentile 95%; a video's weight is its number of rows (observation weights); the
  equal-video-weight variant is reported beside it.
- **Paired comparisons** (e.g. old held-out against new videos is *not* paired; model or configuration comparisons are): per-video mean of paired differences, sign-flip
  test over videos (10,000 flips, exact when at most 16 videos have a non-zero difference), McNemar for paired binary outcomes counted per question, **Holm** correction
  within each family (one family = one metric across the compared arms); "significant" = Holm p < 0.05 and the interval excludes 0.
- **Old against new** (is the new set harder or easier): unpaired, difference of video means with a bootstrap over videos in each group, and a two-sample permutation test over
  video means (10,000 permutations), Holm across the four target families (T1 to T4).
- **MDE:** `mde_clusters` with the stated SD (T2) or the observed between-video SD of the paired differences (any other test), alpha 0.05, power 0.8.
- **Rates with few units** (unanswerable declined, violations): Wilson interval on questions plus the video bootstrap; zero events are bounded with the rule of three
  (3 / n) and the bound is stated.
- Nothing is tuned: no threshold, prompt or setting changes after seeing results on the new data. If a pipeline defect is found while ingesting, it is logged in
  `DEVIATIONS.md` and the data produced before and after the fix are not pooled silently.

## 4. Split rule

- All new videos are `split = heldout`. A video lives in exactly one split; its rows and cases inherit it. No row, case or video is later moved.
- The old splits are unchanged. A video id in any existing dataset is excluded from selection (below), so no video can be both old and new.
- Questions are generated, reviewed and frozen after ingestion, before any evaluation run on them. The reviewer sees the question and the gold evidence only, never a system answer.
- Rows the reviewer cannot answer are `REJECTED` and stay in the file with their reason; they are not edited or rewritten by hand.

## 5. Written selection rule for the new videos (applied before any indexing)

Seed `20261218`. The candidate pool is built by the committed script `eval/dataset-v2/select.cjs`, which implements exactly this rule; the script and its output
(candidate list with the metadata read at the time and the date) are committed before ingestion starts.

1. **Pool.** For each cell of the query plan below, run the YouTube search with the Creative Commons filter (`sp=EgIwAQ%253D%253D`) and take the first 40 results of each query
   with `yt-dlp --flat-playlist`; then read each candidate's metadata with `yt-dlp --dump-json`.
2. **Licence.** Keep a candidate only if its metadata `license` is "Creative Commons Attribution license (reuse allowed)" (CC BY as the uploader declared it). Record the URL and
   the date read. No other licence, no "unknown".
3. **Length.** Short = 20 to 180 s; long = 300 to 1,800 s. Candidates between 180 and 300 s, or outside 20 to 1,800 s, are dropped. Live streams and premieres are dropped.
4. **Novelty.** Drop a candidate whose id (or, for a clip, whose parent id) appears anywhere in tracked files, in `.benchmarks/`, in `test-data/`, in the private eval archives, or
   in the source lists of rag-diverse-sources-v1/-v2-lang, rag-scraped-v1 or the streaming videos. Drop duplicate ids and re-uploads with the same title and uploader.
5. **Children.** Drop a candidate when its title, description, tags or channel name matches (case-insensitive) `kid|child|toddler|baby|nursery|preschool|school ?girl|school ?boy|trẻ em|em bé|bé |thiếu nhi|아이|어린이|아기|孩子|儿童|兒童|宝宝|寶寶`, when
   YouTube marks it made for kids, or when the reviewer reading the title and description judges that children are the subject. The reviewer's reason is recorded.
6. **Quality floor.** Drop a candidate with no audio stream (unless its cell is `no-speech`), width < 360, or a download that fails or has a probe error. Replace it with the
   next candidate of the same cell in the order below. Replacement is allowed only before the first upload; after the first upload a failure is reported, not replaced.
7. **Order inside a cell.** Sort the surviving candidates by `sha256(seed + ":" + youtubeId)` ascending and take them in that order until the cell quota is filled. At most
   **2 videos per uploader channel** in the whole set (the later one in hash order is skipped).
8. **Quotas** (60 videos; each is a cell minimum; the long and short halves are filled together):

   | dimension | quota |
   |---|---|
   | length | 30 short (20 to 180 s) and 30 long (300 to 1,800 s) |
   | language | >= 10 Vietnamese (`vi`); >= 5 Korean or Chinese (`ko`, `zh`; at least 2 of each if the pool allows); >= 5 music or no-speech (audioCondition `music-only` or `no-speech`); the remainder English or other (es, fr, hi, ar, ...) with no language above 50% of the set |
   | genre | at least 2 videos in each of: lecture-slides, news-interview, tutorial, vlog-travel, cooking, sports, screen-recording, podcast, gameplay, documentary-nature, music, animation (the genres of rag-diverse-sources-v1) where the pool allows; the rest by hash order |
   | audio condition | clean-speech, noisy, music-over-speech, music-only, no-speech, silent-track: at least 3 each of noisy and music-over-speech; the labels are from the query cell |
   | visual type | scene-heavy, talking-head, slides, screen-recording, static, blackboard: at least 4 each of scene-heavy, talking-head, slides, screen-recording |

   The query plan (cells and queries) is committed in `select.cjs` before the first search is run; queries are not added after results are seen, except that a cell whose queries
   return fewer than 10 surviving candidates may add queries from a pre-written reserve list that is also in the script (so the reserve is fixed in advance).
9. **Labels.** Stratum labels are the planned ones from the query cell. Ingest-time probing (speech present, language detected in the transcript, visual type from the
   frames) is recorded separately; a mismatch is reported in the final report and the label is **not** changed.
10. **Shortfalls.** If a quota cannot be filled from the pool, the shortfall is recorded, not filled by relaxing the rule. The set is "about 60": the floor is 54 videos;
    below that the run stops and asks.

## 6. Questions and cases (steps 4 and 5)

- **Retrieval rows** (`rag-diverse-v3.jsonl`): the generator, type mix (templated opening, clock-time and chapter rows plus model-written detail rows), seeds, model reviewer and
  review rules of `scripts/ops/build-diverse-cases.cjs` / `eval/rag/diverse-cases-lib.cjs`, about 10 per video. Gold = an interval of the video. The gold text comes from the
  uploader's or automatic captions when the video has them in its speech language (an independent reference, as in v1, `referenceTier` `manual` or `auto-caption`); for a video without usable captions
  the gold text comes from the indexed evidence of the production index (`referenceTier` `indexed`), because no independent reference exists. T2 is reported for each tier
  separately as well as pooled; `indexed` rows are optimistic by construction (the retriever and the gold come from the same text) and this is stated wherever they are pooled.
- **Answer cases:** the builder, reference process and frozen nugget prompt (`eval/judge_v2/prompts/v1/nuggets_extract.txt`) that produced the 68 held-out content cases and the
  abstention cases; at least 120 content questions from at least 40 new videos, at least 30 needing both speech and frames, plus at least 40 unanswerable questions. If
  any step needs a human I cannot do, I stop and ask. The nuggets of the new cases are drafts until the owner's spot check (step 6) is read; the freeze records that status.
- Counts, ids and sha256 only go to git (`eval/nuggets/heldout-v3.sha256.json`); every question, reference, nugget and transcript stays in `.benchmarks/`.

## 7. Spot check (step 6)

A packet of 60 random retrieval rows and 30 random answer cases (seed 20261218, stratified only by the retrieval/answer split of the data) with the question, gold range or
reference, nuggets and a link to the moment, marked by the owner as correct, fixable or wrong. The error rate is "wrong" / total (and, separately, "fixable or wrong") with a
Wilson 95% interval, computed by a script from the owner's labels. The packet and its key are in `.benchmarks/`.

## 8. What would make the set unusable

Reported, not hidden: a licence that turns out not to be CC BY on re-reading; a video that is in an older dataset; a video centred on children; more than 10% of retrieval rows
REJECTED in a stratum; a spot-check "wrong" rate above 10%; any held-out text found in git; `node eval/freeze.cjs --check` failing.
