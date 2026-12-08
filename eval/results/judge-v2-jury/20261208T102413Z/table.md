| Metric | Cases | claude:claude-haiku-4-5-20251001 | codex:gpt-6-luna | Jury average |
|---|---|---|---|---|
| Combined | 100 | 0.886 | 0.881 | 0.884 |
| Claim faithfulness | 97 | 0.932 | 0.946 | 0.939 |
| Nugget recall | 100 | 0.857 | 0.835 | 0.846 |
| Pass rate (0.7) | 100 | 0.880 | 0.900 | |

Computed in code, not judged:

| Metric | Cases | Mean |
|---|---|---|
| Cited ranges that overlap gold | 99 | 1.000 |
| Best-citation IoU with gold | 68 | 0.985 |

Jurors agree on pass/fail for 0.900 of cases. Families: anthropic, openai.

Item-level agreement (similar means above do not mean the jurors agree on items):

- claude:claude-haiku-4-5-20251001 vs codex:gpt-6-luna, 100 cases: per-item mean abs. difference combined 0.088, claim faithfulness 0.096 (97), nugget recall 0.070; identical combined score on 36 of 100; same pass/fail on 90 of 100; Cohen's kappa on pass/fail 0.490.
