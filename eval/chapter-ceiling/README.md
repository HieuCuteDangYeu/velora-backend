# chapter-ceiling: what limits chapter-summary quality

Paired re-analysis of the saved chapter-question runs 101 and 106-112 (`.benchmarks/diverse-e2e-*.json`; background in
`docs/rag-diverse-benchmark-2026-11-19.md`, "What caps the chapter score"). No model is called; the judge scores are the saved
ones (`claude-haiku-5-5`, one sample per answer). "Correct" means judge factual correctness at least 0.7, as in `eval/rag/diverse-e2e-lib.cjs`.

Only **dev** rows that every run answered: 36 questions on 11 videos (12 held-out rows and 53 rows missing from some run are excluded).
Intervals are 95% cluster-bootstrap over videos (5,000 draws, seed 20261207).

```sh
node eval/chapter-ceiling/analyze.cjs            # reads .benchmarks/
node eval/lib/check-run.cjs eval/results/chapter-ceiling/<timestamp>
node --test eval/chapter-ceiling/
```

Result: `eval/results/chapter-ceiling/20261207T044407Z/`.

## Conditions (dev, n = 36; pipeline n = 35, one answer had no judge score)

| Condition | Correct | Mean factual |
|---|---|---|
| Full pipeline, Llama 3.3 70B (run 101) | 0.686 [0.529, 0.862] | 0.717 |
| Our Whisper text, clipped, Llama (109) | 0.611 [0.485, 0.750] | 0.719 |
| Our Whisper text, clipped, Sonnet (110) | 0.778 [0.613, 0.917] | 0.796 |
| Our Whisper text, clipped, gpt-oss-120b (111) | 0.639 [0.524, 0.771] | 0.726 |
| Our Whisper text, clipped, Qwen3.8-27B (112) | 0.639 [0.485, 0.811] | 0.748 |
| Our Whisper text, not clipped, Llama (108) | 0.472 [0.265, 0.706] | 0.626 |
| Reference captions, Llama (107) (circular) | 0.972 [0.914, 1.000] | 0.877 |
| Reference captions, Sonnet (106) (circular) | 0.972 [0.919, 1.000] | 0.914 |

## Paired contrasts (difference in correct rate, a minus b)

| Contrast | Difference | 95% CI |
|---|---|---|
| Reference captions vs our Whisper text (Llama) | +0.361 | [0.200, 0.512] |
| Sonnet vs Llama on Whisper text | +0.167 | [-0.035, 0.361] |
| gpt-oss-120b vs Llama | +0.028 | [-0.094, 0.154] |
| Qwen3.8-27B vs Llama | +0.028 | [-0.100, 0.152] |
| Pipeline vs plain prompt on the same text (Llama) | +0.057 | [-0.143, 0.269] |
| Clipped vs not clipped (Llama) | +0.139 | [-0.036, 0.286] |

What the data supports: the only contrast whose interval excludes zero on the correct rate is the text source (+0.36). Sonnet on mean
factual is +0.077 [0.015, 0.139], so a stronger model gives a small gain, but not on the correct rate. The pipeline is not
distinguishable from the plain prompt on the same text. Clipping helps summary-correct (+0.278 [0.067, 0.474]).

## Caveats

- The caption rows are circular: the judge compares answers with the same captions. Read the text-source effect as an upper bound.
- 36 questions on 11 videos is small; intervals are wide and several contrasts include zero. This is not evidence of "no effect".
- Answer-model labels come from the benchmark doc, since the run files do not record them. Whether run 108 and 109 differ only in
  clipping is taken from the doc too.
- One judge sample per answer; the repo's notes put per-case judge noise at about 0.08.
- The earlier runs were iterated on over weeks, so the pipeline row says nothing about untouched data; held-out rows were not used here.
