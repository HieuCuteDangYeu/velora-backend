# Judge v2

Yes/no decisions in place of one 0-1 "overall score". The model decides, the code computes the number.

## What is judged

Current version: **judge-v2.4** (`settings.json`).

| Score | Decision the judge makes | Number |
|---|---|---|
| Claim faithfulness | per claim: `supported` / `not_supported` by the text inside the cited time ranges | supported / claims |
| Nugget recall (main correctness score) | per key point: `present` / `partial` / `absent` | credit 1 / 0.5 / 0, vital weighted 2x |
| Cited ranges that overlap gold | none, computed in code | cited time ranges that hit a gold interval / cited time ranges |
| Best-citation IoU | none, computed in code | per gold interval with a length, IoU of the best citation; mean |
| Pairwise | which of two answers is better, or tie, asked in both orders | only verdicts that survive the swap |

**Dropped in v2.4: judged citation recall and citation precision.** The answers carry no marker linking a sentence to a
citation (0 of 400 candidate and 0 of 400 baseline answers), so the judge picked the supporting citation itself. Recall
then repeated faithfulness, and precision ("supports any claim") was 1.000 on every case. The saved trace does hold the
pipeline's own claim-to-evidence links, but they are the answer model's report, not part of the answer, and regenerated
answers have none. `JUDGE_V2_SETTINGS=settings.v2.3.json` runs the old version.

Gold overlap uses the lenient hit of `eval/retrieval_ablation` (same reel, overlap >= min(5 s, 30% of the gold length)).
48 of the 128 gold intervals are single video frames, which that rule can never hit; for them (and single-time
citations) lying inside the other range counts, and they have no IoU. The rule ignores evidence type.

```sh
node eval/judge_v2/citation_probe.cjs   # move one citation on 20 answers; no model call
```

- Borderline rule: a score within 0.15 of the 0.7 threshold is judged 2 more times; the mean is the score and the
  majority is the pass/fail.
- The judge writes a one-line reason before every verdict, and sees the gold transcript window (nuggets, pairwise).
- `settings.json` pins the model id, system prompt and prompt files. Prompts are versioned (`prompts/v1` to `v3`);
  change a prompt by adding a file, not editing one.
- **Temperature 0 is enforced** on the pinned model, `claude-haiku-4-5-20251001`, with extended thinking off (see
  `settings.json` for how it was verified). `claude-haiku-5-5` rejects the temperature field. The old judge stays on
  `claude-haiku-5-5` unchanged, so old against v2 differs in model as well as design.
- Jurors from the Gemma or Llama families are refused: they write the answers.

## Data

The v8 development set only (held-out rows are never read). 100 cases with a factual reference
(`lib/data.cjs: selectCases`, seed 20261207). "Fixed answers" are the saved frozen-backend replay answers in
`.benchmarks/`, which is not in git.

## Nuggets (review, then freeze)

`eval/nuggets/dev-100.json` and `dev-100.review.csv`. In the CSV edit `nugget` and `importance` (`vital`/`okay`), or set
`action` to `delete`. To add a nugget, add a row with the case id and a new `nugget_id`.

```sh
node eval/judge_v2/nuggets.cjs import     # CSV -> JSON, status "reviewed"
node eval/judge_v2/nuggets.cjs freeze     # status "frozen" with a content hash
```

Until then runs need `--allow-draft`, and their manifest records `draft`.

## Noise experiment

```sh
# answers: 3 regenerations per case and condition, local Ollama (not the production answer model)
node eval/judge_v2/gen.cjs --reps 3 --concurrency 1
# judge noise: the fixed answers, 5 times, old judge and Judge v2
node eval/judge_v2/noise.cjs --judge-reps 5 --allow-draft
# regeneration noise: each regenerated answer judged once
node eval/judge_v2/noise.cjs --judge-reps 0 --gen <generation run dir> --gen-condition t0.7 --allow-draft
node eval/judge_v2/noise_report.cjs --fixed <fixed run dir> --gen <regeneration judging run dir>[,<second condition run dir>] \
  --identical <generation run dir>   # also: judge noise on word-for-word identical regenerations
# does the quiet judge still catch false statements?
node eval/judge_v2/probe.cjs --limit 20
```

Add `--resume <run dir>` to continue a stopped run. A run stops by itself when the Claude usage limit is spent.

## The one rerun on frozen nuggets (judge-v2.4)

```sh
node eval/judge_v2/noise.cjs --judge-reps 5 --old-control                      # fixed answers, old, v2 and control
node eval/judge_v2/noise.cjs --judge-reps 0 --gen <generation run> --gen-condition t0
node eval/judge_v2/noise.cjs --judge-reps 0 --gen <generation run> --gen-condition t0.7
node eval/judge_v2/noise_report.cjs --fixed <fixed run> --gen <t0 run>,<t0.7 run> --identical <generation run>
node eval/judge_v2/compare.cjs jury --jurors claude:claude-haiku-4-5-20251001,codex:gpt-6-luna --limit 100
node eval/judge_v2/probe.cjs --limit 20 && node eval/judge_v2/probe.cjs --limit 20 --juror codex:gpt-6-luna
node eval/judge_v2/citation_probe.cjs
node eval/judge_v2/push_langfuse.cjs <jury run>            # dry run; add --apply to send
```

No `--allow-draft` and no `--reuse-*`: the prompts and nuggets changed.

## Jury and pairwise

```sh
node eval/judge_v2/compare.cjs jury --jurors claude:claude-haiku-4-5-20251001,codex:gpt-6-luna --limit 100 --allow-draft
# copilot:<model> also works as a juror: add --disable-mcp <your Copilot MCP server names>
node eval/judge_v2/compare.cjs pairwise --a <build A responses.jsonl> --b <build B responses.jsonl> --limit 20
```

A juror that cannot be reached fails; it is never dropped silently. Codex needs its local bridge running; it runs
with the user config ignored, in a read-only sandbox from an empty folder, and has no temperature setting. Copilot runs with every tool denied; it has no
output-schema or temperature option and adds its own system prompt, so it does NOT run at temperature 0.

## Tests

```sh
node --test eval/judge_v2/
```

## Results (2026-12-07)

- `eval/results/judge-v2-report/20261207T145005Z/`: Judge v2 on `claude-haiku-4-5-20251001` at temperature 0 (current).
- `eval/results/judge-v2-report/20261207T083714Z/`: the earlier v2 on `claude-haiku-5-5` without temperature control.
- `eval/results/judge-v2-jury/20261207T185027Z/`: two-family jury, all 100 cases: the pinned Claude judge and
  `codex:gpt-6-luna` (effort low, no temperature control, served by the local ChatGPT bridge).
- `eval/results/judge-v2-jury/20261207T084106Z/`: an earlier partial jury with Copilot `gpt-4.1` (42 cases).

All nugget scores so far use the draft nuggets.
