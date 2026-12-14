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
a listed run changed, a run is read that is not listed, or a listed run is never read. Five runs have no `manifest.json` (the 5c streaming runs and the transcription comparison);
they are pinned by tree hash instead, which proves the files did not change but does not record the run-time build, flags and models: the run `NOTES.md` files do. `out/SOURCES.md` lists this and the newer runs that were set aside.
To add or replace a run: edit `RUNS`, run `python3 eval/paper/registry.py --write`, review the diff, commit.

## What it writes (`out/`)

| file | content |
|---|---|
| `tables/T1..T7*.tex` | booktabs tables; value [95% CI] with rates clipped to [0,1]; bold = significant against the full configuration after Holm; a footnote with n and source |
| `figures/*.pdf` and `.tex` | single-column, grayscale-safe figures (TikZ/pgfplots) and their sources |
| `preview.pdf` | all tables and figures in one document; it is the compile check |
| `numbers.json` | every number used in a table, figure or `FINDINGS.md`, with its source file and selector, the run and the last commit of the run |
| `FINDINGS.md` | ten headline numbers, claims the data do not support, differences from the November report, limitations |
| `SOURCES.md`, `checks.json` | runs and files read; the checks and their results |

## Checks that stop the build

- a table cell that is a number without a source, or a text that is not a label written in the code;
- a number from a run or document that is not registered, or a registered run that was never read;
- a sentence in `FINDINGS.md` that the data contradict (each such claim is asserted against the data while writing it);
- held-out text in `out/`: the build scans every output file for the held-out strings that exist on the machine (the private labelling items, `eval/nuggets/*.json`, the held-out dataset under `.benchmarks`);
  where none exist (a fresh clone) it reports `structural only`: only whitelisted file types are allowed and every cell comes from an aggregate column of a registered table;
- a table that does not compile; a freeze check that fails.

## Reading the tables

T1 retrieval (run b, `any_words` keyword mode, which is not today's default) and T2 temporal grounding; T3 generation; T4A/T4B judge noise and agreement; T5 freshness; T6A/T6B faults and probes; T7A to T7E transcription.
