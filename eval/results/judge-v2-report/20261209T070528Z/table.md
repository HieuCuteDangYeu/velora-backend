# Judge noise: Judge v2 against the old judge

**Paired difference in per-item mean absolute difference, Judge v2 minus old, same 100 answers: -0.032 [95% CI -0.037, -0.027].** Negative means Judge v2 is less noisy.

| Comparison (first minus second) | Items | Mean abs. difference | RMS SD | Pass/fail flip rate |
|---|---|---|---|---|
| fixed answers: Judge v2 (with re-judging) minus old | 100 | -0.032 [95% CI -0.037, -0.027] | -0.032 [95% CI -0.040, -0.025] | -0.160 [95% CI -0.230, -0.090] |
| fixed answers: Judge v2 (single judgement) minus old | 100 | -0.032 [95% CI -0.037, -0.027] | -0.032 [95% CI -0.040, -0.025] | -0.160 [95% CI -0.230, -0.090] |
| fixed answers: control minus old (model only) | 100 | 0.006 [95% CI -0.001, 0.013] | 0.003 [95% CI -0.007, 0.013] | -0.080 [95% CI -0.160, 0.000] |
| fixed answers: Judge v2 (with re-judging) minus control (same model) | 100 | -0.038 [95% CI -0.044, -0.033] | -0.035 [95% CI -0.042, -0.029] | -0.080 [95% CI -0.140, -0.030] |
| t0 regenerations (generation + judge noise): Judge v2 (single judgement) minus old | 100 | -0.025 [95% CI -0.034, -0.014] | 0.003 [95% CI -0.023, 0.023] | -0.140 [95% CI -0.220, -0.060] |
| t0.7 regenerations (generation + judge noise): Judge v2 (single judgement) minus old | 100 | -0.024 [95% CI -0.043, -0.004] | 0.011 [95% CI -0.018, 0.038] | -0.170 [95% CI -0.270, -0.070] |
| identical t0 regenerations (86 cases, judge noise): Judge v2 (single judgement) minus old | 86 | -0.026 [95% CI -0.036, -0.015] | 0.001 [95% CI -0.030, 0.026] | -0.116 [95% CI -0.198, -0.035] |

## Where Judge v2 is worse

- RMS SD, t0 regenerations (generation + judge noise): Judge v2 (single judgement) minus old: 0.003 [95% CI -0.023, 0.023] (interval includes 0)
- RMS SD, t0.7 regenerations (generation + judge noise): Judge v2 (single judgement) minus old: 0.011 [95% CI -0.018, 0.038] (interval includes 0)
- RMS SD, identical t0 regenerations (86 cases, judge noise): Judge v2 (single judgement) minus old: 0.001 [95% CI -0.030, 0.026] (interval includes 0)

## Model confound

The old judge is `claude-haiku-5-5` (default sampling); Judge v2 is `claude-haiku-4-5-20251001` at temperature 0. Their difference mixes method and model.
The control row runs the old prompts on `claude-haiku-4-5-20251001`: model alone changes the mean abs. difference by 0.006 [95% CI -0.001, 0.013].

## Dropped metrics

- Citation recall (judge-v2.3): with no per-claim citation markers it repeated claim faithfulness.
- Judged citation precision (judge-v2.3): "supports any claim" was 1.000 on every case. Replaced by gold overlap and IoU, computed in code.

Citations of the fixed answers (not judged): gold overlap share 1.000 over 99 cases, best-citation IoU 0.985 over 68. Regenerated answers keep the saved citations.

## All rows

| Row | Items | Mean score | Mean SD [95% CI] | Mean abs. difference [95% CI] | RMS SD | Items that changed | Pass/fail flips |
|---|---|---|---|---|---|---|---|
| judge noise (5 repeats, fixed answers) | old: overall (mean of 3 dimensions) | 100 | 0.831 | 0.029 [0.024, 0.034] | 0.033 [0.028, 0.039] | 0.038 | 0.98 | 0.16 |
| judge noise (5 repeats, fixed answers) | old: factualCorrectness | 100 | 0.873 | 0.022 [0.017, 0.028] | 0.026 [0.020, 0.033] | 0.036 | 0.81 | 0.08 |
| judge noise (5 repeats, fixed answers) | old: responseRelevancy | 100 | 0.812 | 0.060 [0.046, 0.076] | 0.066 [0.051, 0.082] | 0.097 | 0.96 | 0.25 |
| judge noise (5 repeats, fixed answers) | old: faithfulness | 100 | 0.809 | 0.029 [0.021, 0.038] | 0.033 [0.024, 0.043] | 0.052 | 0.41 | 0.02 |
| judge noise (5 repeats, fixed answers) | control (old prompts on the v2 model): overall | 100 | 0.815 | 0.033 [0.029, 0.038] | 0.040 [0.034, 0.045] | 0.041 | 0.98 | 0.08 |
| judge noise (5 repeats, fixed answers) | v2 single judgement: combined | 100 | 0.881 | 0.002 [0.001, 0.003] | 0.001 [0.001, 0.003] | 0.006 | 0.09 | 0.00 |
| judge noise (5 repeats, fixed answers) | v2 single judgement: claim faithfulness | 97 | 0.925 | 0.002 [0.000, 0.004] | 0.001 [0.000, 0.003] | 0.009 | 0.03 | 0.00 |
| judge noise (5 repeats, fixed answers) | v2 single judgement: nugget recall | 100 | 0.865 | 0.002 [0.001, 0.003] | 0.002 [0.001, 0.003] | 0.006 | 0.07 | 0.00 |
| judge noise (5 repeats, fixed answers) | v2 with borderline re-judging: combined | 100 | 0.881 | 0.001 [0.001, 0.003] | 0.001 [0.001, 0.003] | 0.005 | 0.09 | 0.00 |
| judge noise (5 repeats, fixed answers) | v2 with borderline re-judging: claim faithfulness | 97 | 0.925 | 0.002 [0.000, 0.004] | 0.001 [0.000, 0.003] | 0.009 | 0.03 | 0.00 |
| judge noise (5 repeats, fixed answers) | v2 with borderline re-judging: nugget recall | 100 | 0.865 | 0.002 [0.000, 0.003] | 0.002 [0.001, 0.003] | 0.006 | 0.07 | 0.00 |
| answer regeneration (3 regenerations, t0, each judged once) | old: overall | 100 | 0.752 | 0.030 [0.025, 0.037] | 0.038 [0.031, 0.046] | 0.043 | 0.97 | 0.17 |
| answer regeneration (3 regenerations, t0, each judged once) | v2 single judgement: combined | 100 | 0.867 | 0.011 [0.004, 0.021] | 0.013 [0.004, 0.025] | 0.047 | 0.14 | 0.03 |
| answer regeneration (3 regenerations, t0, each judged once) | v2 single judgement: claim faithfulness | 100 | 0.855 | 0.015 [0.002, 0.033] | 0.017 [0.002, 0.039] | 0.084 | 0.06 | 0.04 |
| answer regeneration (3 regenerations, t0, each judged once) | v2 single judgement: nugget recall | 100 | 0.878 | 0.009 [0.003, 0.016] | 0.010 [0.003, 0.019] | 0.037 | 0.11 | 0.02 |
| answer regeneration (3 regenerations, t0.7, each judged once) | old: overall | 100 | 0.749 | 0.063 [0.051, 0.076] | 0.078 [0.063, 0.095] | 0.091 | 0.99 | 0.25 |
| answer regeneration (3 regenerations, t0.7, each judged once) | v2 single judgement: combined | 100 | 0.863 | 0.045 [0.028, 0.064] | 0.054 [0.034, 0.077] | 0.102 | 0.46 | 0.08 |
| answer regeneration (3 regenerations, t0.7, each judged once) | v2 single judgement: claim faithfulness | 100 | 0.848 | 0.061 [0.033, 0.093] | 0.071 [0.040, 0.106] | 0.160 | 0.20 | 0.10 |
| answer regeneration (3 regenerations, t0.7, each judged once) | v2 single judgement: nugget recall | 100 | 0.877 | 0.034 [0.021, 0.049] | 0.040 [0.026, 0.059] | 0.080 | 0.38 | 0.10 |
| judge noise (3 judgements of identical t0 regenerations) | old: overall | 86 | 0.755 | 0.028 [0.023, 0.033] | 0.035 [0.030, 0.041] | 0.036 | 0.97 | 0.14 |
| judge noise (3 judgements of identical t0 regenerations) | v2 single judgement: combined | 86 | 0.860 | 0.008 [0.001, 0.016] | 0.009 [0.002, 0.019] | 0.037 | 0.10 | 0.02 |
| judge noise (3 judgements of identical t0 regenerations) | v2 single judgement: claim faithfulness | 86 | 0.846 | 0.008 [0.000, 0.023] | 0.009 [0.000, 0.028] | 0.064 | 0.02 | 0.02 |
| judge noise (3 judgements of identical t0 regenerations) | v2 single judgement: nugget recall | 86 | 0.874 | 0.007 [0.001, 0.015] | 0.008 [0.001, 0.018] | 0.036 | 0.08 | 0.01 |

Paired difference in per-item mean absolute difference (negative = Judge v2 is less noisy):
- single judgement v2 vs old (MAD v2 - old): -0.032 [95% CI -0.037, -0.027] over 100 items
- v2 with borderline vs old (MAD v2 - old): -0.032 [95% CI -0.037, -0.027] over 100 items

Borderline re-judging: 70 of 500 fixed-answer judgements were re-judged (14 of 100 cases at least once).

Noise split (root-mean-square SD per item; generation = sqrt(total^2 - judge^2), approximate):

| Condition and score | Items | Judge | Regenerated, judged once | Generation only |
|---|---|---|---|---|
| t0 / old: overall | 100 | 0.038 | 0.043 | 0.021 |
| t0 / v2 single judgement: combined | 100 | 0.006 | 0.047 | 0.047 |
| t0 / v2 single judgement: claim faithfulness | 97 | 0.009 | 0.085 | 0.085 |
| t0 / v2 single judgement: nugget recall | 100 | 0.006 | 0.037 | 0.036 |
| t0.7 / old: overall | 100 | 0.038 | 0.091 | 0.083 |
| t0.7 / v2 single judgement: combined | 100 | 0.006 | 0.102 | 0.102 |
| t0.7 / v2 single judgement: claim faithfulness | 97 | 0.009 | 0.151 | 0.151 |
| t0.7 / v2 single judgement: nugget recall | 100 | 0.006 | 0.080 | 0.080 |

Identical regenerations: 86 of 100 cases. Paired MAD v2 - old on them: -0.026 [95% CI -0.036, -0.015] over 86 items.
