# Goal 9B: stronger statistics for the generation ablation

Needs the private held-out archive on this machine (Goal 4b's per-item archive, checked against `archive.sha256` in its manifest; labeller A's export from Goal 6).
Nothing with held-out text is committed: code, aggregates and sha256 only. Private files live in `~/Documents/velora-eval-archives/stats-9b/` (override `STATS9B_PRIVATE_DIR`)
and `~/Documents/velora-eval-archives/human-calibration/` (override `HC_PRIVATE_DIR`). Python standard library only; always run with `python3 -B` (a `__pycache__` would block the replay runner's clean-tree check).

```sh
eval/stats-9b/run                     # items 1, 2, 3 and the packet description -> eval/results/stats-9b/<ts>/ (CSVs, STATS-9B.md, manifest.json)
eval/stats-9b/run --check <run dir>   # regenerate to a temp folder, byte-compare every output, re-hash the inputs
eval/stats-9b/packet                  # (re)build the second-labeller packet in the private folder; refuses if one exists (--force)
eval/stats-9b/run-b <labels-B.json>   # once labeller B has exported: A-B kappa and raw agreement -> a new eval/results/stats-9b/<ts>/
python3 -B -m unittest discover -s eval/stats-9b -p 'test_*.py'
python3 -B -m unittest discover -s eval/stats -p 'test_*.py'
node --test eval/human_calibration/page.test.cjs
node eval/freeze.cjs --check
```

| item | module | outputs |
|---|---|---|
| 1 video-level tests for every row of comparisons.csv, Holm in the same families | `gen9b.cluster_comparisons` | `cluster_comparisons.csv`, `significance_changes.csv` |
| 1 ICC, design effect, per question type (exploratory) | `gen9b.icc_rows`, `category_rows` | `icc.csv`, `per_category.csv` |
| 2 repeated replays of full, no_sufficiency_check, no_verifier | `repeats9b` | `repeats_*.csv` |
| 3 PPI with a video bootstrap, human-only differences | `ppi9b.ppi_rows` | `ppi_video.csv` |
| 4 second-labeller packet and A-B agreement | `packet9b`, `build_packet.cjs`, `LABELLER-B-GUIDE.md` | `packet_sample.json`, private `packet-B/`, `agreement_AB.csv` |
| 5 report | `report9b.py` | `STATS-9B.md` |

Reconstruction guards: the rebuilt originals must equal the committed `comparisons.csv` (115 rows), the Goal 6 `ppi.csv` rows and, for run 1 of the repeats, `comparisons.csv` again; any difference stops the run.
New statistics are in `eval/stats/velora_stats_gen.py` (with `velora_stats_ext.py` from Goal 9A) and are covered by known-answer tests.

## The repeated replays (item 2)

Run 1 is Goal 4b. Runs 2 and 3 replay the same frozen fixtures through the real workflow (hosted Llama 3.3 70B for ANSWER, local gemma4 for the other roles), one request at a time:

```sh
node eval/gen_ablation/runner.cjs generate --env-file <private env> --configs full,no_sufficiency_check,no_verifier --goal stats-9b   # add --resume <dir> to continue
node eval/gen_ablation/score.cjs --gen <that run dir> --nuggets heldout-68 --goal stats-9b                                              # Judge v2.4, frozen nuggets
```

The env file is a private copy (never committed): the Nov 9 production env backup plus the settings that Goal 4b recorded in `production-settings.json`. After both runs are scored, the per-item
folders (answers) are archived outside the repo; `repeat-inputs.json` records the archive's sha256 and the run folders, and the pipeline reads the archive from there.
