# STATS-9A: stronger statistics for retrieval and streaming

Run `20261214T224126Z` from commit `580b71db`. Inputs are committed data only (retrieval run b and the streaming runs listed in `eval/paper/sources.json`), verified against that registry's tree hashes before anything is computed. 10,000 resamples or permutations, fixed seeds (see `manifest.json`). No existing result file was changed. Regenerate with `eval/stats-9a/run`.

## Flagged: statements that the new numbers do not support

The four statements from the brief, each decided from the data:

| statement | verdict | evidence |
|---|---|---|
| The reranker is significant in 3 of 6 cells | **CONTRADICTED at the video level** | The reading that reproduces '3 of 6' is MRR in the 2 populations (test, pool) x 3 scopes: question-level tests give 3 of 6 significant (test reel mrr, test mixed:4 mrr, pool whole mrr); video-level tests give 0 of 6. Reading the 6 cells as test videos x 3 scopes x (MRR, Recall@5) the counts are 2 and 0. The smallest video-level Holm p for the reranker is 0.082. |
| RRF k=10 is better on all 22 videos | **CONTRADICTED** | The most videos on which k=10 beats k=60 in any scope and metric is 14 of 22 (mixed:4 mrr). Per cell: reel mrr: better 7, worse 4, tied 11 of 22; reel recall5: better 5, worse 1, tied 16 of 22; mixed:4 mrr: better 14, worse 3, tied 5 of 22; mixed:4 recall5: better 7, worse 2, tied 13 of 22; whole mrr: better 7, worse 6, tied 9 of 22; whole recall5: better 5, worse 5, tied 12 of 22. |
| The keyword branch adds at most +0.013 MRR | **CONTRADICTED** | Gain from the keyword branch (full minus no-keyword-branch, MRR, with the video-resampled 95% interval): test reel mrr: -0.008 [-0.045, +0.024]; test mixed:4 mrr: -0.036 [-0.066, +0.003]; test whole mrr: +0.018 [-0.033, +0.071]; pool reel mrr: -0.008 [-0.029, +0.013]; pool mixed:4 mrr: -0.033 [-0.051, -0.012]; pool whole mrr: +0.023 [-0.014, +0.064]. 2 of 6 point estimates exceed +0.013 (test whole mrr, pool whole mrr); the interval's upper end exceeds it in 3 of 6. On the reel and mixed scopes the point estimates are negative (the branch does not help on average), so '+0.013' holds there as a statement about point estimates, not about what the interval allows; on the whole scope it is exceeded. |
| The final build indexed 30 of 30 | **consistent** | 5c-groq: 30/30 of the first run's videos, 33/33 reels in total, counting interrupted reel 099b9161 as indexed (its timing is excluded); 5c-cloudflare: 30/30 of the first run's videos, 30/30 reels in total, counting interrupted reel 3be4da1b as indexed (its timing is excluded). The build before the fixes indexed 17 of 30 and 5b (the first fix build) 28 of 30, so '30/30' is true of the two final arms only. |

Other places where these numbers disagree with what Goal 8 put in `eval/paper/out` (left unchanged here, to be revised in the paper build):

- **eval/paper/out T1 (bold = significant), FINDINGS.md headline 2 and unsupported-claim 1.** 7 test-population cells that T1 prints in bold lose significance at the video level (keyword_only, no_reranker). The statement that the reranker is the only retrieval component whose removal significantly hurts MRR rests on question-level p-values and does not survive in the reel and mixed scopes.
- **eval/paper/out FINDINGS.md unsupported-claim 5 (freshness intervals overlap in every group, no end-to-end provider difference).** Paired by video, Cloudflare is faster than Groq on the 5 to 9 minute clips by 64.6 s (Hodges-Lehmann, 95% interval -97.0 to -44.7 s, 9 videos, exact p = 0.008, Holm over the 3 groups 0.023). The unpaired median intervals do overlap, as stated, but a paired test sees a difference they cannot. The arms ran one after the other, so provider and time are confounded.
- **eval/paper/out FINDINGS.md unsupported-claim 3 (no speed-up from the fix).** Paired on the 7 clips of 5 to 9 minutes that indexed both before and after, the final Cloudflare build is faster by 107.9 s (interval -456.9 to -48.3 s, exact p = 0.016). The 100 s clips show no shift. The pairs are only the clips that indexed before the fix, so this is a survivor comparison; it qualifies 'no speed-up' for the mid-length group rather than reversing it.
- **the numbers 131 and 101 (and 2.3 % and 2.9 %).** Confirmed, but 5 of the 131 (and of the 101) are repeat attempts that 5b's own table includes from the unlisted run 20261211T1015Z-5b-repeat. Counting only reels in the listed runs' freshness.jsonl gives 126 attempts (bound 2.3 %) and 96 after the fixes (bound 3.1 %).

## Headline numbers

1. 8 of 78 retrieval comparisons are significant with videos as the unit, against 18 at the question level; 10 lose significance and 0 gain it.
2. Reranker, reel-scope MRR on the 9 test videos: -0.096 [-0.141, -0.051], video-level Holm p = 0.117; worse on 8 of 9 videos.
3. With 9 videos the smallest possible two-sided p is 0.0039; in a family of 7 Holm rejects nothing unless some comparison has all 9 videos agreeing.
4. Design effect 1.66 (ICC 0.064): the 102 test questions are worth about 62 independent ones.
5. Minimum detectable MRR difference with 9 videos: 0.037 (RRF k=10) to 0.122 (reranker), reel scope; 13 to 117 videos for 0.03, 26 to 260 for 0.02.
6. Indexing, first run to 5b: 11 gains, 0 losses on the same 30 videos (exact McNemar p < 0.001); both final arms 30 of 30.
7. 100 s clips, 5b minus first: Hodges-Lehmann shift -9.4 s [-24.4, +10.3], Wilcoxon p = 0.492 (no change).
8. Cloudflare minus Groq, 5 to 9 minute clips: -64.6 s [-97.0, -44.7], 9 pairs, Holm p = 0.023 (sequential arms).
9. Cost model, searchable: 92 s + 27.6 s per video minute, R^2 0.75 (OLS, 92 attempts).
10. Zero-event bounds confirmed: 131 attempts <= 2.3 %, 101 <= 2.9 %, 52 fault trials <= 5.6 %, 20 <= 13.9 %.

## 1. Video-level (cluster) tests for retrieval

Run b, 78 comparisons (42 on the 9 test videos and 36 on all 22 pool videos; every row of comparisons.csv, 3 scopes, MRR and Recall@5). Paired difference = configuration minus full (RRF k=60 + reranker). The confidence interval resamples videos (10,000 draws, seed 20261207) and is the same interval comparisons.csv already reports; the new part is the p-value. The video-level p-value flips the sign of each whole video's contribution: exact over all 2^k sign patterns when the test has at most 16 non-zero videos (the 9 test videos: 512 patterns), 10,000 Monte Carlo draws for the 22 pool videos. Holm correction inside the same families as comparisons.csv (population x scope x metric).

**Result:** 18 of 78 comparisons were significant at the question level; 8 are significant at the video level. 10 lose significance and 0 gain it.

| population | scope | config | metric | diff vs full [95% CI] | p_holm question-level | p_holm video-level | change |
|---|---|---|---|---|---|---|---|
| test | reel | keyword_only | recall5 | -0.167 [-0.227, -0.106] | <0.001 | 0.055 | significant -> not significant |
| test | reel | keyword_only | mrr | -0.114 [-0.148, -0.074] | <0.001 | 0.055 | significant -> not significant |
| test | reel | no_reranker | mrr | -0.096 [-0.141, -0.051] | 0.007 | 0.117 | significant -> not significant |
| test | mixed:4 | keyword_only | recall5 | -0.196 [-0.262, -0.118] | <0.001 | 0.109 | significant -> not significant |
| test | mixed:4 | keyword_only | mrr | -0.114 [-0.171, -0.054] | 0.002 | 0.164 | significant -> not significant |
| test | mixed:4 | no_reranker | mrr | -0.089 [-0.143, -0.013] | 0.019 | 0.398 | significant -> not significant |
| test | whole | keyword_only | mrr | -0.257 [-0.334, -0.183] | <0.001 | 0.055 | significant -> not significant |
| all-pool-videos | reel | rrf_k10 | mrr | +0.022 [+0.004, +0.040] | 0.019 | 0.254 | significant -> not significant |
| all-pool-videos | whole | no_reranker | recall5 | -0.066 [-0.104, -0.025] | 0.026 | 0.054 | significant -> not significant |
| all-pool-videos | whole | no_reranker | mrr | -0.077 [-0.134, -0.020] | 0.004 | 0.098 | significant -> not significant |

Still significant at the video level: test videos: keyword_only whole recall5; pool: keyword_only mixed:4 mrr, keyword_only mixed:4 recall5, keyword_only reel mrr, keyword_only reel recall5, keyword_only whole mrr, keyword_only whole recall5, rrf_k10 mixed:4 mrr.

**Why the test videos cannot say much.** With 9 videos the smallest two-sided p-value a sign-flip test can return is 2/512 = 0.0039. In a family of 7 configurations Holm needs the smallest p to be at most 0.0071, so nothing in a family can be rejected unless at least one of its comparisons has all 9 videos going the same way; if one video disagrees the exact p is at least 0.0078 (Holm 0.055 as the smallest in the family). That is a property of nine videos, not of the reranker. For Recall@5, videos whose hits do not change at all drop out of the test and raise the floor further.

**Reading.** Once whole videos are the unit, 8 of 78 comparisons stay significant instead of 18, because questions from one video move together and the question-level tests counted them as independent. The reranker's MRR drop on the reel scope (-0.096, interval -0.141 to -0.051) keeps its interval away from zero but no longer reaches significance after Holm correction (unadjusted p = 0.020, Holm p = 0.117).

**Sentence for the paper.** "We test every comparison with video as the unit: the confidence interval resamples videos, and the p-value comes from a sign-flip permutation test that flips the sign of each whole video's paired difference, Holm-corrected within scope and metric. On the 9 test videos, removing the reranker lowers reel-scope MRR by 0.096 (95% CI -0.141 to -0.051; video-level Holm p = 0.117), and with nine videos Holm can reject nothing in a family unless some comparison has all nine videos agreeing (smallest attainable p = 0.0039). Of 78 comparisons, 18 were significant at the question level and 8 at the video level."

## 2. Clustering and effective sample size

ICC(1) is the one-way random-effects intraclass correlation of the per-question reciprocal rank within videos (ANOVA estimator, unequal videos handled with the adjusted mean size n0). Design effect = 1 + (m - 1) ICC with m the mean questions per video (a negative ICC is clipped at 0); effective n = questions / design effect. Table: the full configuration; all configurations are in `icc.csv`.

| population | scope | questions | videos | ICC | design effect | effective n |
|---|---|---|---|---|---|---|
| test | reel | 102 | 9 | 0.064 | 1.66 | 61.5 |
| test | mixed:4 | 102 | 9 | 0.074 | 1.77 | 57.7 |
| test | whole | 102 | 9 | 0.039 | 1.40 | 72.9 |
| all-pool-videos | reel | 242 | 22 | 0.028 | 1.28 | 188.7 |
| all-pool-videos | mixed:4 | 242 | 22 | 0.006 | 1.06 | 228.4 |
| all-pool-videos | whole | 242 | 22 | 0.000 | 1.00 | 241.3 |

Across all 57 scope-configuration rows the ICC runs from -0.001 to 0.126 and the design effect from 1.00 to 2.30.

**Per-video consistency** (mean reciprocal rank of the configuration against full, videos with at least 3 questions; better / worse / tied; exact two-sided sign test on the non-tied videos). Recall@5 is in `per_video_consistency.csv`.

| population | scope | config | metric | videos | better | worse | tied | sign-test p |
|---|---|---|---|---|---|---|---|---|
| test | reel | no_reranker | mrr | 9/9 | 1 | 8 | 0 | 0.039 |
| test | reel | rrf_k10 | mrr | 9/9 | 2 | 2 | 5 | 1.000 |
| test | reel | no_keyword_branch | mrr | 9/9 | 3 | 4 | 2 | 1.000 |
| test | mixed:4 | no_reranker | mrr | 9/9 | 2 | 7 | 0 | 0.180 |
| test | mixed:4 | rrf_k10 | mrr | 9/9 | 5 | 2 | 2 | 0.453 |
| test | mixed:4 | no_keyword_branch | mrr | 9/9 | 5 | 2 | 2 | 0.453 |
| test | whole | no_reranker | mrr | 9/9 | 4 | 5 | 0 | 1.000 |
| test | whole | rrf_k10 | mrr | 9/9 | 2 | 3 | 4 | 1.000 |
| test | whole | no_keyword_branch | mrr | 9/9 | 3 | 5 | 1 | 0.727 |
| all-pool-videos | reel | no_reranker | mrr | 22/22 | 6 | 16 | 0 | 0.052 |
| all-pool-videos | reel | rrf_k10 | mrr | 22/22 | 7 | 4 | 11 | 0.549 |
| all-pool-videos | reel | no_keyword_branch | mrr | 22/22 | 7 | 11 | 4 | 0.481 |
| all-pool-videos | mixed:4 | no_reranker | mrr | 22/22 | 4 | 16 | 2 | 0.012 |
| all-pool-videos | mixed:4 | rrf_k10 | mrr | 22/22 | 14 | 3 | 5 | 0.013 |
| all-pool-videos | mixed:4 | no_keyword_branch | mrr | 22/22 | 13 | 5 | 4 | 0.096 |
| all-pool-videos | whole | no_reranker | mrr | 22/22 | 6 | 13 | 3 | 0.167 |
| all-pool-videos | whole | rrf_k10 | mrr | 22/22 | 7 | 6 | 9 | 1.000 |
| all-pool-videos | whole | no_keyword_branch | mrr | 22/22 | 6 | 10 | 6 | 0.454 |

**Reading.** Questions in one video agree only weakly (ICC 0.064 for the full reel scope on the test videos), but with about 11.3 questions per video the design effect is 1.66, so the 102 test questions carry the information of about 62 independent ones. Without the reranker the reel-scope MRR is lower on 8 of 9 test videos and higher on 1; the sign test over videos gives p = 0.039.

**Sentence for the paper.** "Questions within a video are weakly correlated (ICC 0.06 for reel-scope reciprocal rank on the 9 test videos; 0.00 to 0.13 across configurations and scopes), but with about 11 questions per video the design effect is 1.7, so the 102 test questions are worth about 62 independent ones. Without the reranker reel-scope MRR was lower on 8 of 9 test videos (sign test p = 0.039)."

## 3. Power and future sample size

Minimum detectable difference in MRR (two-sided alpha 0.05, 80% power) for a paired comparison with k videos: (t(0.975, k-1) + t(0.80, k-1)) x sd / sqrt(k), where sd is the standard deviation of the per-video mean differences (configuration minus full, one number per video). The sd is estimated from the pool of 22 videos (more videos, a steadier estimate) and, as a check, from the 9 test videos. It is a normal-theory approximation and slightly optimistic for a permutation test at small k.

| sd from | scope | config | sd between videos | MDE 9 | MDE 22 | MDE 40 | MDE 60 | videos for MDE 0.03 | videos for MDE 0.02 |
|---|---|---|---|---|---|---|---|---|---|
| test | reel | no_keyword_branch | 0.047 | 0.051 | 0.030 | 0.022 | 0.017 | 22 | 47 |
| test | reel | no_reranker | 0.088 | 0.094 | 0.055 | 0.040 | 0.033 | 71 | 156 |
| test | reel | rrf_k10 | 0.043 | 0.046 | 0.027 | 0.020 | 0.016 | 19 | 39 |
| test | mixed:4 | no_keyword_branch | 0.054 | 0.057 | 0.034 | 0.024 | 0.020 | 28 | 59 |
| test | mixed:4 | no_reranker | 0.157 | 0.168 | 0.099 | 0.071 | 0.058 | 218 | 488 |
| test | mixed:4 | rrf_k10 | 0.047 | 0.050 | 0.030 | 0.022 | 0.017 | 22 | 47 |
| test | whole | no_keyword_branch | 0.087 | 0.093 | 0.055 | 0.040 | 0.032 | 69 | 152 |
| test | whole | no_reranker | 0.168 | 0.179 | 0.105 | 0.076 | 0.062 | 248 | 554 |
| test | whole | rrf_k10 | 0.063 | 0.068 | 0.040 | 0.029 | 0.023 | 38 | 81 |
| all-pool-videos | reel | no_keyword_branch | 0.050 | 0.054 | 0.031 | 0.023 | 0.018 | 25 | 52 |
| all-pool-videos | reel | no_reranker | 0.114 | 0.122 | 0.072 | 0.052 | 0.042 | 117 | 260 |
| all-pool-videos | reel | rrf_k10 | 0.035 | 0.037 | 0.022 | 0.016 | 0.013 | 13 | 26 |
| all-pool-videos | mixed:4 | no_keyword_branch | 0.043 | 0.045 | 0.027 | 0.019 | 0.016 | 18 | 38 |
| all-pool-videos | mixed:4 | no_reranker | 0.123 | 0.131 | 0.077 | 0.056 | 0.045 | 135 | 300 |
| all-pool-videos | mixed:4 | rrf_k10 | 0.044 | 0.047 | 0.027 | 0.020 | 0.016 | 19 | 40 |
| all-pool-videos | whole | no_keyword_branch | 0.084 | 0.089 | 0.052 | 0.038 | 0.031 | 63 | 140 |
| all-pool-videos | whole | no_reranker | 0.152 | 0.162 | 0.095 | 0.069 | 0.056 | 204 | 456 |
| all-pool-videos | whole | rrf_k10 | 0.065 | 0.069 | 0.040 | 0.029 | 0.024 | 39 | 84 |

**Reading.** With 9 videos the experiment can only detect MRR differences of about 0.04 to 0.16 (for the reranker, RRF k=10 and keyword-branch comparisons, using the 22-video spread), and the reranker comparison is the noisiest because videos disagree widely about how much the reranker helps. Detecting a 0.03 difference on the reel scope would take about 13 to 117 videos depending on the comparison, and a 0.02 difference 26 to 260.

**Sentence for the paper.** "With 9 test videos and the observed between-video spread (sd 0.035 to 0.152 in the per-video MRR difference for the reranker, RRF k=10 and keyword-branch comparisons), the minimum detectable MRR difference at 80% power and alpha 0.05 is about 0.04 for the RRF k=10 comparison and 0.12 for the reranker on the reel scope; detecting 0.03 would need about 13 to 117 videos and 0.02 about 26 to 260."

## 4. Freshness, paired by video

Searchable time (seconds from upload to the first reader-visible probe tick), per length group, on the videos indexed in both runs. Shift = second run minus first run (negative = the second is faster); estimator = Hodges-Lehmann (median of Walsh averages) with a 95% percentile bootstrap interval over videos (10,000 draws); test = exact two-sided Wilcoxon signed-rank (zero differences dropped, tied ranks averaged); Holm across the three groups of a comparison. The 5c arms use the excluding-interrupted-reel tables, as their NOTES direct. Faster/slower = number of videos where the second run was faster / slower.

| comparison | group | pairs | shift s [95% CI] | faster/slower | p exact | p Holm | note |
|---|---|---|---|---|---|---|---|
| 5b minus first | 100 s clips | 10 | -9.4 [-24.4, +10.3] | 6/4 | 0.492 | 0.594 |  |
| 5b minus first | 5-9 min clips | 7 | -36.0 [-400.0, +285.5] | 5/2 | 0.297 | 0.594 |  |
| 5b minus first | 15-60 min talks | 0 | - | - | - | - | no video indexed in both runs (11 indexed in 5b, 0 in first) |
| 5c-cloudflare minus 5c-groq | 100 s clips | 9 | -5.1 [-30.0, +23.3] | 5/4 | 0.984 | 0.984 |  |
| 5c-cloudflare minus 5c-groq | 5-9 min clips | 9 | -64.6 [-97.0, -44.7] | 8/1 | 0.008 | 0.023 |  |
| 5c-cloudflare minus 5c-groq | 15-60 min talks | 10 | +31.7 [-12.8, +67.0] | 3/7 | 0.160 | 0.320 |  |

Extra (not asked for): the first run against each final arm.

| comparison | group | pairs | shift s [95% CI] | faster/slower | p exact | p Holm | note |
|---|---|---|---|---|---|---|---|
| 5c-groq minus first | 100 s clips | 9 | +0.5 [-14.2, +11.9] | 4/5 | 1.000 | 1.000 |  |
| 5c-groq minus first | 5-9 min clips | 7 | -58.0 [-407.6, +1.3] | 5/2 | 0.109 | 0.219 |  |
| 5c-groq minus first | 15-60 min talks | 0 | - | - | - | - | no video indexed in both runs (13 indexed in 5c-groq, 0 in first) |
| 5c-cloudflare minus first | 100 s clips | 10 | -9.5 [-27.6, +11.0] | 7/3 | 0.432 | 0.432 |  |
| 5c-cloudflare minus first | 5-9 min clips | 7 | -107.9 [-456.9, -48.3] | 7/0 | 0.016 | 0.031 |  |
| 5c-cloudflare minus first | 15-60 min talks | 0 | - | - | - | - | no video indexed in both runs (10 indexed in 5c-cloudflare, 0 in first) |

**Indexed against failed**, exact McNemar on the 30 videos every run processed (a_only = indexed in the first-named run only). Interrupted reels count as indexed.

| comparison | videos | indexed in first | indexed in second | first only | second only | p exact |
|---|---|---|---|---|---|---|
| first vs 5b | 30 | 17/30 | 28/30 | 0 | 11 | <0.001 |
| first vs 5c-groq | 30 | 17/30 | 30/30 | 0 | 13 | <0.001 |
| first vs 5c-cloudflare | 30 | 17/30 | 30/30 | 0 | 13 | <0.001 |
| 5c-groq vs 5c-cloudflare | 30 | 30/30 | 30/30 | 0 | 0 | 1.000 |

**Reading.** The fixes changed whether videos index at all: 11 videos that failed before indexed in 5b and none went the other way (p < 0.001), and both final arms indexed all 30 (13 gains, 0 losses against the first run). For speed, the 100 s clips show no shift (5b minus first -9.4 s, p = 0.492), the talks cannot be paired because none indexed before, and the one clear difference is Cloudflare faster than Groq on the 5 to 9 minute clips (-64.6 s, Holm p = 0.023), and the arms ran one after the other.

**Sentence for the paper.** "Pairing the same videos across runs, the fixes took indexing from 17 to 28 of 30 videos in the first fix build (exact McNemar p < 0.001, 11 gains, 0 losses) and to 30 of 30 in the final arms; the time to searchable of the 100 s clips did not change (Hodges-Lehmann shift -9.4 s, 95% CI -24.4 to +10.3, 10 pairs, Wilcoxon p = 0.492). Between providers, the 5 to 9 minute clips were 65 s faster with Cloudflare (95% CI -97 to -45, 9 pairs, Holm p = 0.023); the arms ran sequentially, so provider and time of day are confounded."

## 5. Cost model

searchable_s = a + b x duration_s on the indexed first attempts of 5b and both final arms (92 attempts, 33 videos; each video appears up to three times, so the intervals resample whole videos, 10,000 draws). OLS and Theil-Sen (median of pairwise slopes, intercept = median of y - b x; its R^2 is that line's 1 - SSE/SST). b is shown in seconds per minute of video; a in seconds. Same model for playable_s on the same attempts. The interrupted reels are excluded as in item 4. Residual plot data: `cost_residuals.csv`.

| metric | scope | method | attempts | fixed overhead a, s [95% CI] | b, s per video minute [95% CI] | R^2 [95% CI] |
|---|---|---|---|---|---|---|
| searchable | pooled (5b + both final arms) | OLS | 92 | 91.7 [27.7, 158.8] | 27.6 [20.2, 34.4] | 0.75 [0.63, 0.88] |
| searchable | pooled (5b + both final arms) | Theil-Sen | 92 | 104.8 [75.7, 141.0] | 27.8 [16.5, 32.5] | 0.75 [0.58, 0.87] |
| searchable | 5b | OLS | 31 | 88.5 [5.2, 191.3] | 34.9 [25.5, 42.5] | 0.83 [0.67, 0.95] |
| searchable | 5b | Theil-Sen | 31 | 90.5 [47.4, 117.9] | 31.4 [24.6, 41.8] | 0.82 [0.64, 0.94] |
| searchable | 5c-groq | OLS | 32 | 109.1 [42.4, 183.9] | 23.9 [15.5, 30.7] | 0.75 [0.62, 0.91] |
| searchable | 5c-groq | Theil-Sen | 32 | 107.5 [77.2, 183.9] | 27.3 [12.5, 32.3] | 0.72 [0.49, 0.91] |
| searchable | 5c-cloudflare | OLS | 29 | 101.5 [42.3, 147.8] | 22.2 [14.9, 30.5] | 0.76 [0.68, 0.92] |
| searchable | 5c-cloudflare | Theil-Sen | 29 | 126.7 [52.8, 148.5] | 18.8 [14.6, 30.5] | 0.74 [0.59, 0.91] |
| playable | pooled (5b + both final arms) | OLS | 92 | -4.9 [-54.0, 46.8] | 13.6 [6.9, 19.7] | 0.58 [0.35, 0.85] |
| playable | pooled (5b + both final arms) | Theil-Sen | 92 | 8.9 [-17.3, 35.3] | 15.4 [3.8, 19.4] | 0.55 [0.12, 0.84] |
| playable | 5b | OLS | 31 | -11.7 [-68.6, 54.4] | 14.8 [6.2, 21.7] | 0.61 [0.35, 0.91] |
| playable | 5b | Theil-Sen | 31 | -2.5 [-18.6, 34.7] | 17.3 [4.5, 19.8] | 0.58 [-0.00, 0.89] |
| playable | 5c-groq | OLS | 32 | -4.6 [-57.7, 55.5] | 13.9 [6.7, 19.8] | 0.59 [0.32, 0.86] |
| playable | 5c-groq | Theil-Sen | 32 | 4.9 [-16.9, 37.8] | 17.5 [3.8, 19.9] | 0.50 [0.06, 0.86] |
| playable | 5c-cloudflare | OLS | 29 | 12.6 [-36.9, 51.6] | 11.1 [4.4, 18.7] | 0.51 [0.31, 0.87] |
| playable | 5c-cloudflare | Theil-Sen | 29 | 12.3 [-18.4, 33.1] | 13.7 [3.4, 18.7] | 0.46 [-0.15, 0.85] |

**Reading.** After about 92 seconds of fixed overhead, a reel becomes searchable roughly 28 seconds per minute of video, and the straight line explains 75% of the variance; the robust Theil-Sen line agrees (105 s and 28 s per minute). A reel is playable almost immediately plus about 14 s per minute (intercept -5 s, interval includes zero).

**Sentence for the paper.** "Time to searchable grows linearly with video length: 92 s (95% CI 28 to 159) plus 27.6 s per minute of video (20.2 to 34.4; R^2 = 0.75; 92 attempts on 33 videos, intervals resampling videos); the Theil-Sen fit gives 105 s plus 27.8 s per minute. Playable time is 13.6 s per minute (6.9 to 19.7) with no detectable fixed overhead."

## 6. Zero-event bounds

Event = an attempt with at least one SQL or Qdrant probe violation (attempts), or a trial that did not settle, diverged after recovery or showed a probe violation (fault trials). Bound = one-sided 95% Clopper-Pearson upper limit; with no events it equals 1 - 0.05^(1/n). Attempts come from each run's all-attempts series (table_before_after.csv), cross-checked against the reels in freshness.jsonl; fault trials are counted as fault_scenarios.csv counts them (baseline and control excluded; the 5 first-pass duplicate trials the harness reran are left out, with a sensitivity row below).

| run | attempts in all-attempts series | reels in freshness.jsonl | repeat attempts from the unlisted 5b-repeat run | violations in series | violations in freshness.jsonl |
|---|---|---|---|---|---|
| first | 30 | 30 | 0 | 0 | 0 |
| 5b | 38 | 33 | 5 | 0 | 0 |
| 5c-groq | 33 | 33 | 0 | 0 | 0 |
| 5c-cloudflare | 30 | 30 | 0 | 0 | 0 |

| scope | basis | n | events | upper 95% bound |
|---|---|---|---|---|
| attempts monitored: first | all-attempts series of the run's table | 30 | 0 | 9.5 % |
| attempts monitored: 5b | all-attempts series of the run's table | 38 | 0 | 7.6 % |
| attempts monitored: 5c-groq | all-attempts series of the run's table | 33 | 0 | 8.7 % |
| attempts monitored: 5c-cloudflare | all-attempts series of the run's table | 30 | 0 | 9.5 % |
| attempts monitored: all four runs | all-attempts series | 131 | 0 | 2.3 % |
| attempts monitored: after the fixes (5b + 5c-groq + 5c-cloudflare) | all-attempts series | 101 | 0 | 2.9 % |
| attempts monitored: all four runs | reels in the listed runs' freshness.jsonl only | 126 | 0 | 2.3 % |
| attempts monitored: after the fixes | reels in the listed runs' freshness.jsonl only | 96 | 0 | 3.1 % |
| fault trials: build before the fix (first run) | trials counted by fault_scenarios.csv, baseline and control excluded | 32 | 0 | 8.9 % |
| fault trials: fixed build (5c-fault) | trials counted by fault_scenarios.csv, baseline and control excluded | 20 | 0 | 13.9 % |
| fault trials: both builds | trials counted by fault_scenarios.csv | 52 | 0 | 5.6 % |
| fault trials: build before the fix, including the duplicate trials the harness left out | adds the 5 first-pass duplicate trials (2 did not settle in the 120 s window) | 37 | 2 | 16.1 % |
| index failures: 5c-groq, the 30 videos of the first run | indexed = not failed in freshness.jsonl (interrupted reels count as indexed) | 30 | 0 | 9.5 % |
| index failures: 5c-cloudflare, the 30 videos of the first run | indexed = not failed in freshness.jsonl (interrupted reels count as indexed) | 30 | 0 | 9.5 % |
| index failures: both final arms together, first-run videos | 60 attempts | 60 | 0 | 4.9 % |

**The numbers in the brief:**

| claim | claimed n | computed n | claimed bound | computed bound | status | where |
|---|---|---|---|---|---|---|
| attempts monitored (all four runs) | 131 | 131 | 2.3 % | 2.3 % | confirmed | all-attempts series of each run's table_before_after.csv |
| attempts monitored after the fixes | 101 | 101 | 2.9 % | 2.9 % | confirmed | 5b + 5c-groq + 5c-cloudflare all-attempts series |
| fault trials, both builds, baseline and control excluded | 52 | 52 | 5.6 % | 5.6 % | confirmed | fault_scenarios.csv counting |
| fault trials of the fixed build | 20 | 20 | 13.9 % | 13.9 % | confirmed | 5c-fault fault_scenarios.csv |

**Reading.** All four numbers are confirmed: no inconsistent state in 131 attempts (at most 2.3 % per attempt), none in 101 attempts on the fixed builds (at most 2.9 %), and every one of 52 fault trials recovered (at most 5.6 % per trial; 13.9 % for the 20 trials of the fixed build alone). 5 of the attempts are repeat attempts that 5b's own table includes from an unlisted run; without them the figures are 2.3 % and 3.1 %.

**Sentence for the paper.** "We monitored 131 indexing attempts (101 on the fixed builds) with a probe that read the SQL store about every 0.2 s (and, in the runs after the first, the vector store as well) and saw no inconsistent state; the one-sided 95% Clopper-Pearson upper bound on the per-attempt rate is 2.3 % (2.9 % for the fixed builds). All 52 fault-injection trials (kill, kill mid-persist, Qdrant restart, duplicate delivery) recovered with no divergence, an upper bound of 5.6 % per trial (13.9 % for the 20 trials of the fixed build)."

## 7. Method notes and limits

- Video-level p-values for Recall@5 flip the sign of each video's summed hit differences, so they are not McNemar tests; the question-level McNemar p-values stay in `cluster_comparisons.csv` as `orig_p`.
- The exact sign-flip test is exact over the non-zero videos; with 22 videos it is a 10,000-draw Monte Carlo estimate (never exactly zero).
- `cluster_p_equal_video_weights` flips the unweighted mean of video means instead; it is reported next to the primary p and does not change the conclusions below the table.
- The retrieval populations are the 9 test videos and the pool of all 22 videos (the pool includes the 13 dev videos used to choose the convex weights).
- Retrieval run b used `any_words` keyword mode, not today's `all_words` default; the production keyword branch fires on none of the production queries (run a), so keyword-branch comparisons describe a branch that production does not exercise.
- Streaming per-video timings are the committed `table_attempts.csv` values (derived from `freshness.jsonl` and stage logs that are not in git); each row was cross-checked against `freshness.jsonl` for video, group, duration and indexed status.
- The 5c arms ran one after the other; provider, time of day and queue state are confounded. Paired tests remove between-video differences, not these.
- Hodges-Lehmann intervals with 7 or 9 pairs are coarse; the bootstrap cannot give a narrow interval from so few videos.
- Power figures assume the between-video spread seen in this data; a different set of videos can have a different spread.
