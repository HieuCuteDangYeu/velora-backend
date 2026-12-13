# Human calibration of Judge v2.4 (Goal 6)

Does the judge agree with people? Two labellers label the same 100 answers (20 held-out cases x 5 configurations of the generation
ablation) without seeing the configuration or any judge score; the analysis compares them with Judge v2.4.

Held-out text (questions, answers, evidence, key points) is **never committed**. It lives in `PRIVATE_DIR`
(`~/Documents/velora-eval-archives/human-calibration/`, override with `HC_PRIVATE_DIR`): `key.json`, `capture.json`, `items.json`,
`judge_records.json`, `nugget_weights.json`, `labelling.html`, `labels/` and `work/` (the extracted Goal 4b archive, checked against
`archive.sha256` in its manifest). Git gets code, `eval/results/human-calibration/sample.json` (case ids) and aggregate results only.

## For the labellers

1. Open `~/Documents/velora-eval-archives/human-calibration/labelling.html` in Chrome or Firefox (double-click; no server).
2. Type your labeller id (`A` or `B`). Read the guide once. Label; progress is saved in the browser after every click.
3. Close the tab whenever you like and open the same file in the same browser to continue. Press **Export JSON** at the end of every
   session (it downloads `labels-A.json`; later exports of the same labeller replace the older ones in the analysis).
   If the browser ever forgets your progress, **Import JSON** with your last export restores it.
4. Per item: judge each claim against the cited text, each key point present/partial/absent, then acceptable yes/no. Keys: 1/2/3
   set the highlighted row and move on, arrows move, `n` next item, `p` previous.

Expect about 4 to 6 minutes per item (an item has 4 claims and 7 key points on average; refusals take a minute), so roughly 7 to 9
hours per labeller for all 100, best done in four or five sittings.

## After labelling

```sh
python3 eval/human_calibration/analyze.py          # reads labels-*.json from <private>/labels and ~/Downloads
```

Writes `eval/results/human-calibration/<timestamp>/` with `agreement.csv`, `scores_by_config.csv`, `ppi.csv`, `ranking.csv`,
`disagreements.csv`, `manifest.json`, `NOTES.md`. With only labeller A the run still works and says that human-human agreement is
missing. A leak check refuses to finish if any held-out text reached an output file; `node eval/human_calibration/leak_check.cjs <dirs>`
scans any folder before a commit.

## How it was built (rerunnable)

```sh
node eval/human_calibration/prepare.cjs sample    # 20 cases, 5 configs, shuffled; sample.json (ids) + private key.json
node eval/human_calibration/prepare.cjs capture   # re-run the pinned judge to keep its claim split and nugget verdicts (resumable)
node eval/human_calibration/prepare.cjs records   # judge_records.json and nugget_weights.json for the analysis
node eval/human_calibration/prepare.cjs page      # labelling.html and items.json
```

Why `capture`: the saved Goal 4b records hold only counts (claims, present/partial/absent), not claim texts or nugget verdicts. The
labels have to line up one to one with Judge v2.4's own claims and key points, so the judge (claude-haiku-4-5-20251001, temperature 0,
same prompts) was run again on exactly these answers. The re-run reproduces the frozen claim count on part of the answers only; the
reproduction table is in `capture.json` and in every analysis manifest. Claim-level and key-point agreement is against the re-run;
score-level numbers, pass/fail and the PPI correction use the frozen Goal 4b records.

## Tests

```sh
python3 -m unittest discover -s eval/stats -p 'test_*.py'            # known-answer tests, incl. weighted kappa, PPI, Spearman, Kendall
python3 -m unittest discover -s eval/human_calibration -p 'test_*.py'  # fake labellers: a judge copy gives kappa 1, random gives about 0
node --test eval/human_calibration/page.test.cjs                      # headless Chrome: label, close, reopen, continue, export, import
node eval/freeze.cjs --check
```
