#!/usr/bin/env python3
"""One command: every paper table, figure and number from the registered result runs.

    eval/paper/build            rebuild eval/paper/out/ (tables, figures, numbers.json, FINDINGS.md, SOURCES.md, checks.json)
    eval/paper/build --check    rebuild into a temporary folder and fail if it differs from the committed out/ (what a clean checkout must satisfy)

Needs python3 (standard library), node (freeze check) and pdflatex with pgfplots and booktabs (figures and the table preview).
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import checks  # noqa: E402
import figures  # noqa: E402
import findings  # noqa: E402
import paperlib as P  # noqa: E402
import registry  # noqa: E402
import tables_a as TA  # noqa: E402
import tables_b as TB  # noqa: E402
import tables_c as TC  # noqa: E402
import tables_d as TD  # noqa: E402
import tables_e as TE  # noqa: E402
import tables_f as TF  # noqa: E402
import tables_g as TG  # noqa: E402
import tables_h as TH  # noqa: E402
import update  # noqa: E402
import update_h  # noqa: E402
from paperlib import BuildError  # noqa: E402

RUN_KEYS = {
    "retrieval_b": "retrieval/20261209T091937Z", "retrieval_a": "retrieval/20261209T090358Z",
    "judge_report": "judge-v2-report/20261209T070528Z", "jury": "judge-v2-jury/20261208T102413Z",
    "gen": "gen_ablation/20261209T163918Z", "human": "human-calibration/20261217T145746Z",
    "stream_first": "streaming/20261210T025923Z", "stream_5b": "streaming/20261211T1015Z-5b",
    "stream_5c_fault": "streaming/20261212T0924Z-5c-fault", "stream_5c_groq": "streaming/20261212T1437Z-5c-groq",
    "stream_5c_cf": "streaming/20261212T2046Z-5c-cloudflare", "stream_5c_tr": "streaming/20261212T1000Z-5c-transcription",
    "tr_retrieval": "transcription/20261213T0710Z-retrieval",
    "s9a": "stats-9a/20261214T224126Z", "s9b": "stats-9b/20261215T025918Z",
    "s9b_g2": "stats-9b/20261214T232058Z", "s9b_g3": "stats-9b/20261215T005125Z",
    "s9b_s2": "stats-9b/20261215T005154Z", "s9b_s3": "stats-9b/20261215T021611Z",
    "hls": "hls/20261216T1745Z",
    "models_audit": "models/20261217T0030Z", "models_answers": "models/20261217T0430Z-answers", "models_retrieval": "models/20261217T0130Z-retrieval",
    "d2_spot": "dataset-v2/20261221T2100Z-spot-check",
    "ret_v3": "retrieval-v3/20261221T1552Z", "fresh_v3": "freshness-v3/20261221T1554Z", "mod_v3": "models-v3/20261221T1521Z-retrieval", "gen_v3": "generation-v3/20261222T0654Z-analysis", "ans_v3": "models-v3-answers/20261222T1100Z-analysis", "ux_v3": "ux-v3/20261223T1812Z",
}
TABLES = [("T1_retrieval", TA.t1_retrieval), ("T1B_test_videos", TD.t1b_test), ("T1B_all_videos", TD.t1b_all), ("T2_temporal", TA.t2_temporal),
          ("T3_generation", TA.t3_generation), ("T3B_differences", TD.t3b_differences), ("T3C_repeats", TD.t3c_repeats),
          ("T4A_judge_noise", TB.t4a_noise), ("T4B_judge_agreement", TB.t4b_agreement), ("T5_freshness", TB.t5_freshness),
          ("T5B_paired_shifts", TD.t5b_paired_shifts), ("T5C_paired_indexing", TD.t5c_mcnemar),
          ("T6A_faults", TB.t6_faults), ("T6B_probes", TB.t6_probes), ("T6C_zero_events", TD.t6c_zero_events), ("T7A_segments", TC.t7a_segments),
          ("T7B_freshness_by_provider", TC.t7b_freshness), ("T7C_retrieval_by_provider", TC.t7c_retrieval),
          ("T7D_accuracy", TC.t7d_accuracy), ("T7E_failure_modes", TC.t7e_failures), ("T8A_cost_model", TD.t8a_cost), ("T8B_power", TD.t8b_power),
          ("T9_seeking", TE.t9_seeking), ("T10_segment_tradeoff", TE.t10_segment_tradeoff), ("T10B_segment_tests", TE.t10b_tests), ("T10C_segment_cost", TE.t10c_cost),
          ("T11_abr", TE.t11_abr), ("T11B_abr_app_buffer", TE.t11b_abr_app_buffer), ("T11C_abr_tests", TE.t11c_abr_tests), ("T11V_validation", TE.t11v_validation), ("T11W_validation_segments", TE.t11w_validation_segments),
          ("T12_answer_models", TF.t12_answer_models), ("T12B_answer_model_tests", TF.t12b_model_tests), ("T12C_sufficiency", TF.t12c_sufficiency), ("T12D_development_comparisons", TF.t12d_development),
          ("T13_retrieval_models", TF.t13_retrieval_models), ("T13B_retrieval_model_tests", TF.t13b_tests), ("T13C_retrieval_model_cost", TF.t13c_cost),
          ("T14A_dataset_checks", TG.t14a_spot_check), ("T14B_spot_check_strata", TG.t14b_strata), ("T14C_t2_sensitivity", TG.t14c_sensitivity),
          ("T15A_retrieval_v3_reel", TH.t15a_reel), ("T15B_retrieval_v3_scopes", TH.t15b_other), ("T15C_retrieval_v3_paired", TH.t15c_paired), ("T15D_retrieval_v3_headline", TH.t15d_headline),
          ("T15E_retrieval_v3_sensitivity", TH.t15e_sensitivity), ("T15F_retrieval_v3_tiers", TH.t15f_tiers), ("T16A_freshness_v3", TH.t16a_freshness),
          ("T17A_models_v3", TH.t17a_models), ("T17B_models_v3_tests", TH.t17b_model_tests),
          ("T18A_generation_v3", TH.t18a_generation), ("T18B_decline_v3", TH.t18b_decline), ("T18C_generation_v3_differences", TH.t18c_differences), ("T18D_generation_v3_replays", TH.t18d_replays), ("T18E_generation_v3_old_new", TH.t18e_old_new),
          ("T19A_answer_models_v3", TH.t19a_answer_models), ("T19B_answer_model_tests_v3", TH.t19b_answer_model_tests),
          ("T20A_ux_latency_v3", TH.t20a_ux_latency), ("T20B_ux_rates_v3", TH.t20b_ux_rates), ("T20C_ux_stages_v3", TH.t20c_ux_stages)]

PREVIEW = r"""\documentclass[10pt]{article}
\usepackage[T1]{fontenc}\usepackage{booktabs}\usepackage{graphicx}\usepackage[margin=0.7in,landscape]{geometry}
\begin{document}
\raggedbottom
%TABLES%
%FIGS%
\end{document}
"""


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def build(out: Path, freeze: bool = True) -> dict:
    reg_problems = registry.check()
    if reg_problems:
        raise BuildError("source registry check failed:\n  " + "\n  ".join(reg_problems))
    S = registry.load()
    regs = {**S["runs"], **{"doc:" + k: v for k, v in S["documents"].items()}}
    reg = P.Registry(runs=regs)
    runs = {k: P.Run(v, regs) for k, v in RUN_KEYS.items()}
    # an A-B agreement run (stats-9b run-b) is read only if one is registered; T4B reads it once labeller B's export has been analysed
    ab = sorted(k for k in S["runs"] if k.startswith("stats-9b/") and (registry.RESULTS / k / "agreement_AB.csv").is_file())
    if ab:
        runs["s9b_ab"] = P.Run(ab[-1], regs)
    docs = {"nov": P.Doc("docs/rag-diverse-benchmark-2026-11-19.md", regs), "env": P.Doc(".env.example", regs)}
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    tex_names, cells = [], 0
    for name, fn in TABLES:
        t = fn(reg, runs)
        write(out / "tables" / f"{name}.tex", t.latex())
        tex_names.append(name)
        cells += t.cells
    write(out / "tables" / "all_tables.tex", "".join(f"\\input{{tables/{n}}}\n" for n in tex_names))

    meta: dict = {}
    for f in figures.ALL:
        f(runs, reg, out / "figures", meta)
    fig_names = sorted(p.stem for p in (out / "figures").glob("*.pdf"))

    md = findings.build_findings(reg, runs, docs)
    write(out / "FINDINGS.md", md)
    write(out / "PAPER-UPDATE.md", update.build_update(reg, runs, docs))
    write(out / "FINDINGS-v3.md", "# Findings, Goal 13B (results v3)\n\nGenerated by eval/paper/build from the registered runs; the same section is in PAPER-UPDATE.md. Copy: eval/results/FINDINGS-v3.md.\n\n" + update_h.build_v3(reg, runs))

    # preview: every table and figure in one compiled document (proves the LaTeX is valid)
    prev = PREVIEW.replace("%TABLES%", "\n".join(f"\\paragraph{{{n.split('_')[0]}}}\\input{{tables/{n}}}\\clearpage" for n in tex_names)).replace(
        "%FIGS%", "\n".join(f"\\begin{{figure}}[h]\\centering\\includegraphics{{figures/{n}.pdf}}\\caption{{{n.replace('_', ' ')}}}\\end{{figure}}" for n in fig_names))
    env = dict(os.environ, SOURCE_DATE_EPOCH="1", FORCE_SOURCE_DATE="1")
    with tempfile.TemporaryDirectory() as td:
        shutil.copytree(out / "tables", Path(td) / "tables"); shutil.copytree(out / "figures", Path(td) / "figures")
        (Path(td) / "preview.tex").write_text(prev)
        for _ in range(2):
            p = subprocess.run(["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "preview.tex"], cwd=td, capture_output=True, text=True, env=env, timeout=300)
            if p.returncode != 0:
                raise BuildError("the tables do not compile:\n" + "\n".join(p.stdout.splitlines()[-25:]))
        shutil.copy(Path(td) / "preview.pdf", out / "preview.pdf")

    numbers = {"note": "Every number used in a table, figure or FINDINGS.md. 'commit' is the last commit that touched the source run or document.",
               "numbers": dict(sorted(reg.items.items())), "figures": meta}
    write(out / "numbers.json", json.dumps(numbers, indent=1, sort_keys=True) + "\n")

    report = {"registry": "ok", "table_cells_with_source": cells, "tables": len(tex_names), "figures": len(fig_names)}
    report.update(checks.check_numbers(reg.items))
    report.update(checks.check_all_runs_read(runs))
    scan = checks.scan_for_heldout(out)
    freeze_res = checks.check_freeze() if freeze else {"passed": None, "line": "skipped (--no-freeze)"}
    # environment-dependent results are printed, not written: out/ must be identical on every machine
    report["heldout_scan"] = {"files_scanned": scan["files_scanned"], "result": "no held-out text found"}
    report["environment"] = {"heldout_scan_mode": scan["mode"], "references": scan["references"], "freeze_check": freeze_res}
    report["newer_runs_not_used"] = checks.newer_runs_not_used()
    report["runs_without_manifest_registered_instead"] = sorted(k for k, v in S["runs"].items() if v["registry_substitute"])
    env_part = report.pop("environment")
    write(out / "checks.json", json.dumps(report, indent=1, sort_keys=True) + "\n")
    report["environment"] = env_part
    write(out / "SOURCES.md", sources_md(S, runs, report))
    # the scan must also cover files written after it (SOURCES.md, checks.json)
    checks.scan_for_heldout(out)
    return report


def sources_md(S: dict, runs: dict, report: dict) -> str:
    L = ["# Sources\n", "Every run below is registered in `eval/paper/sources.json` with the sha256 of its whole file tree and the commit that last touched it. The build refuses a changed or unlisted run.\n",
         "| run | role | files in run | files read | manifest | last commit |", "|---|---|---|---|---|---|"]
    for k, r in runs.items():
        e = S["runs"][r.rel]
        L.append(f"| `{r.rel}` | {e['role']} | {e['files']} | {', '.join(sorted(r.used))} | {'manifest.json' if e['manifest'] else 'none (registry substitute)'} | `{e['lastCommit'][:8]}` |")
    L.append("\n## Documents quoted\n")
    for k, e in S["documents"].items():
        L.append(f"- `{k}`: {e['role']} (`{e['lastCommit'][:8]}`)")
    L.append("\n## Runs without a manifest.json\n")
    L.append("Five runs were written by scripts that did not produce a manifest: " + ", ".join(f"`{x}`" for x in report["runs_without_manifest_registered_instead"]) +
             ". They are pinned by tree hash in the registry instead. That proves the files have not changed since the registry was written; it does not record the build, flags or models at run time the way a manifest does (the run NOTES.md files state them).\n")
    L.append("## Newer runs in the same families that were not used\n")
    nr = report["newer_runs_not_used"]
    L.append("\n".join(f"- `{fam}`: " + ", ".join(f"`{x}`" for x in v) for fam, v in sorted(nr.items())) or "none")
    L.append("\nThese are Goal 5 re-runs and repeats without manifests or notes (three files each). They were listed and set aside; none is read.\n")
    return "\n".join(L)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="rebuild into a temporary folder and compare with the committed out/")
    ap.add_argument("--no-freeze", action="store_true", help="skip node eval/freeze.cjs --check (tests only)")
    ap.add_argument("--out", default=str(HERE / "out"))
    a = ap.parse_args(argv)
    try:
        if a.check:
            with tempfile.TemporaryDirectory() as td:
                tmp = Path(td) / "out"
                build(tmp, not a.no_freeze)
                res = subprocess.run(["diff", "-rq", str(tmp), a.out], capture_output=True, text=True)
                if res.returncode != 0:
                    print("out/ differs from a fresh build:\n" + res.stdout.replace(str(tmp), "<fresh>").replace(a.out, "<committed>"))
                    return 1
                print("build --check: a fresh build is byte-identical to the committed out/")
                return 0
        report = build(Path(a.out), not a.no_freeze)
        print(json.dumps({k: report[k] for k in ("tables", "figures", "table_cells_with_source", "numbers", "runs_read")}, indent=1))
        print("freeze:", report["environment"]["freeze_check"]["line"]); print("held-out scan:", report["environment"]["heldout_scan_mode"], "-", ", ".join(f"{r['reference']}={'present' if r['present'] else 'absent'}" for r in report["environment"]["references"]))
        return 0
    except BuildError as e:
        print("BUILD FAILED: " + str(e), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
