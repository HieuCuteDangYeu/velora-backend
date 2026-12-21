# Paper build: tables, figures and numbers from one command

```sh
eval/paper/build            # rebuild eval/paper/out/ from the registered result runs
eval/paper/build --check    # rebuild into a temporary folder; fail if it differs from the committed out/
python3 -m unittest discover -s eval/paper -p 'test_*.py'
```

Needs `python3` (standard library only), `node` (the freeze check) and `pdflatex` with `pgfplots` and `booktabs` (figures and the compile check of the tables).
`node eval/freeze.cjs --check` reads the git-ignored `.benchmarks/` datasets; in a fresh checkout link them in first (`ln -s <main checkout>/.benchmarks .benchmarks`), or run with `--no-freeze` (the check is then recorded as skipped in `out/checks.json`).

## What is read

Only the runs listed in `registry.py` (`RUNS`) and recorded in `sources.json` with the sha256 of each run's whole file tree and the last commit that touched it. The build fails if
a listed run changed, a run is read that is not listed, or a listed run is never read. Six more runs come from Goals 9A and 9B (`stats-9a/...`, `stats-9b/...`: the video-level statistics, the repeated-replay summaries and the scoring and generation folders of the two extra replays); all have run-time manifests, and the per-item files of the replays are archived outside the repository (their sha256 is in `eval/stats-9b/repeat-inputs.json`).
Five runs have no `manifest.json` (the 5c streaming runs and the transcription comparison);
they are pinned by tree hash instead, which proves the files did not change but does not record the run-time build, flags and models: the run `NOTES.md` files do. `out/SOURCES.md` lists this and the newer runs that were set aside.
Goal 11 adds one run, `hls/20261216T1745Z` (the HLS experiments of `eval/hls`: session logs as `.jsonl.gz`, the csv files that `eval/hls/analyze.py` writes from them, the Android validation and a `manifest.json`), read by `tables_e.py` (T9, T10, T10B, T10C, T11, T11B, T11C, T11V, T11W), the figure `fig_seek_vs_segment` and the HLS section of `PAPER-UPDATE.md` (`update_e.py`). The build reads only the csv files and the manifest; `python3 -B eval/hls/analyze.py <run>` regenerates the csv files from the logs.
To add or replace a run: edit `RUNS`, run `python3 eval/paper/registry.py --write`, review the diff, commit.

## What it writes (`out/`)

| file | content |
|---|---|
| `tables/T1..T11*.tex` | booktabs tables; value [95% CI] with rates clipped to [0,1]; bold = significant against the full configuration after Holm; a footnote with n and source |
| `figures/*.pdf` and `.tex` | single-column, grayscale-safe figures (TikZ/pgfplots) and their sources |
| `preview.pdf` | all tables and figures in one document; it is the compile check |
| `numbers.json` | every number used in a table, figure or `FINDINGS.md`, with its source file and selector, the run and the last commit of the run |
| `FINDINGS.md` | ten headline numbers, statistics with videos as the unit (section 1b), claims the data do not support, differences from the November report, limitations |
| `PAPER-UPDATE.md` | every number or claim that differs from the Goal 8 build (`baseline/goal8-FINDINGS.md`), old -> new with its source files, and paste-ready sentences for the abstract, the research-question topics, the limitations and the conclusion |
| `SOURCES.md`, `checks.json` | runs and files read; the checks and their results |

## Checks that stop the build

- a table cell that is a number without a source, or a text that is not a label written in the code;
- a number from a run or document that is not registered, or a registered run that was never read;
- a sentence in `FINDINGS.md` that the data contradict (each such claim is asserted against the data while writing it);
- held-out text in `out/`: the build scans every output file for the held-out strings that exist on the machine (the private labelling items, `eval/nuggets/*.json`, the held-out dataset under `.benchmarks`);
  where none exist (a fresh clone) it reports `structural only`: only whitelisted file types are allowed and every cell comes from an aggregate column of a registered table;
- a table that does not compile; a freeze check that fails.

## Reading the tables

Bold in T1 and T3 marks significance with videos as the unit (Goals 9A and 9B); T1b and T3B print the video-level and the question-level Holm p side by side. T1b: retrieval differences from full on the 9 test videos and on all 22 videos; T3B: generation differences with human correction and the three replays; T3C: the replays; T5B, T5C: paired freshness and indexing tests; T6C: zero-event upper bounds; T8A, T8B: cost model and power.
T4B shows human A against human B as *pending*. When labeller B has exported, run `eval/stats-9b/run-b <labels-B.json>`, commit its output folder under `eval/results/stats-9b/`, add it to `RUNS` in `registry.py`, run `registry.py --write` and rebuild: the A-B rows then read the new `agreement_AB.csv`.

T9A to T9C are the Goal 13A dataset checks (the owner's spot check of 60 retrieval rows, the answer-case error from the nugget review, and the design counts of the pre-specified T2 sensitivity analysis), read from `eval/results/dataset-v2/`.

T1 retrieval (run b, `any_words` keyword mode, which is not today's default) and T2 temporal grounding; T3 generation; T4A/T4B judge noise and agreement; T5 freshness; T6A/T6B faults and probes; T7A to T7E transcription.
