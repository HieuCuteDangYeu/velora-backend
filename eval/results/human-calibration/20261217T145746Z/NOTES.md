# Human calibration of Judge v2.4

Generated 2026-12-17T14:57:54.006843+00:00 from commit `7247faa6`. Numbers below are copied from the CSV files in this folder.

## Method

20 of the 68 judged held-out content cases were sampled (seed 20261214, stratified by question category; 5 are scene descriptions). For each case the saved answers of five configurations (full, naive_rag, no_verifier, no_sufficiency_check, transcript_only) were pooled and shuffled into 100 answers with the configuration and every judge score hidden. Each labeller marked, on the claim split and the frozen key points that Judge v2.4 itself produced, whether each claim is supported by the cited text, whether each key point is present, partial or absent, and whether the answer is acceptable. The claim split comes from re-running the pinned judge (claude-haiku-4-5-20251001, temperature 0) on these 100 answers, because the Goal 4b records keep counts only. Agreement is Cohen's kappa (linear-weighted for the three-level key points) with 95% bootstrap intervals that resample whole cases. Judge scores are corrected with prediction-powered inference: judge mean over all 68 cases plus the mean human-minus-judge difference on the labelled answers.

## Labellers

- A: 99 of 100 items complete (`labels-A.json`).
- B: 100 of 100 items complete (`labels-B.json`).

## Headline numbers

- Human A vs judge, answer acceptable vs judge pass: kappa 0.57 [0.38, 0.74]; claim support: kappa 0.78 [0.65, 0.89]; key-point presence: weighted kappa 0.85 [0.78, 0.90].
- Human B vs judge, answer acceptable vs judge pass: kappa 0.65 [0.47, 0.83]; claim support: kappa 0.79 [0.66, 0.91]; key-point presence: weighted kappa 0.82 [0.75, 0.89].
- Human A vs human B, answer acceptable: kappa 0.76 [0.55, 0.91].
- For context, two LLM jurors (Claude vs GPT) agreed on pass/fail with kappa 0.49 on the 100 development cases.
- The judge re-run used for the claim split reproduces the frozen pass/fail with kappa 0.89 (raw agreement 0.95); claim-level agreement is against the re-run, score-level numbers are against the frozen records.
- Combined score, A: human 0.612, judge 0.632; judge minus human +0.020 [-0.011, +0.049]; Spearman 0.91.
- Combined score, B: human 0.610, judge 0.625; judge minus human +0.015 [-0.019, +0.042]; Spearman 0.91.
- Combined score, mean of labellers: human 0.614, judge 0.632; judge minus human +0.017 [-0.016, +0.044]; Spearman 0.92.
- Full configuration, combined score (A): judge 0.843, human-corrected 0.828 [0.747, 0.910].
- Full configuration, combined score (B): judge 0.843, human-corrected 0.842 [0.760, 0.923].
- Full configuration, combined score (mean of labellers): judge 0.843, human-corrected 0.835 [0.756, 0.914].
- Ranking of the five configurations (A): Kendall tau-b 1.00; 10 of 10 pairwise differences keep their sign.
- Ranking of the five configurations (B): Kendall tau-b 1.00; 10 of 10 pairwise differences keep their sign.
- Ranking of the five configurations (mean of labellers): Kendall tau-b 1.00; 10 of 10 pairwise differences keep their sign.
- Pass/fail disagreements with the judge (all labellers together): 38 (5 citation-window problem, 2 claim-split problem, 20 judge too lenient, 11 judge too strict).

## Limitations

- Twenty cases (100 answers) from one held-out set; intervals are wide and the five configurations of a case are not independent, which is why the bootstrap resamples cases.
- The labellers are the author and a classmate, not domain experts, and they know the system exists; they did not see the configuration or any judge score, but the answers differ visibly in style.
- Claim-level and key-point agreement is measured against a re-run of the judge on the same answers; the re-run matches the frozen run's claim count on part of the answers only (see `manifest.json`).
- The held-out questions, answers and key points are kept outside git; this folder holds ids and aggregates only.
- Several cases can come from the same video; the bootstrap treats cases as independent.
