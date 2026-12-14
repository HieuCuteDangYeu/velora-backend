"""Goal 9B item 3: human-corrected (prediction-powered) differences with video clustering, and human-only paired differences."""
from __future__ import annotations

import csv
from pathlib import Path

from common9b import G, HC_PRIVATE, HC_RUN, RESAMPLES, SEED, InputMismatch, S, load_json, sha256_file

import analyze as HA  # eval/human_calibration/analyze.py (put on sys.path by common9b; the other `analyze` modules are loaded under private names)

TOL = 6e-5
OTHERS = ["no_verifier", "no_sufficiency_check", "transcript_only", "naive_rag"]
LABEL_DIRS = [HC_PRIVATE / "labels", Path.home() / "Downloads"]


def load_labeller_a() -> tuple[dict, dict, dict]:
    """The study files, labeller A's export (its sha256 must equal the one recorded by the Goal 6 run) and that run's manifest."""
    manifest = load_json(HC_RUN / "manifest.json")
    study = HA.load_study(HC_PRIVATE)
    labels = HA.load_labels(LABEL_DIRS, study["key"])
    if "A" not in labels:
        raise InputMismatch(f"labeller A's export is not in {', '.join(str(d) for d in LABEL_DIRS)}")
    want = manifest["labellers"]["A"]["sha256"]
    if labels["A"]["sha256"] != want:
        raise InputMismatch(f"labels-A.json sha256 {labels['A']['sha256']} differs from the {want} that the Goal 6 run analysed")
    return study, labels, manifest


def committed_ppi() -> dict:
    with open(HC_RUN / "ppi.csv", newline="", encoding="utf8") as fh:
        return {(r["human"], r["metric"], r["target"]): r for r in csv.DictReader(fh)}


def ppi_rows(study: dict, labels: dict, video_of: dict[str, str], *, resamples: int = RESAMPLES, seed: int = SEED, verify: bool = True) -> list[dict]:
    key, cap, jrec, wts = study["key"], study["capture"]["items"], study["judge"]["rows"], study["weights"]
    by_item = {it["itemId"]: it for it in key["items"]}
    judge = {(r["config"], r["caseId"]): r for r in jrec}
    H = {iid: HA.human_item(lab, cap[iid], wts[by_item[iid]["caseId"]]) for iid, lab in labels["A"]["labels"].items()}
    human = {(by_item[i]["config"], by_item[i]["caseId"]): h for i, h in H.items()}
    old = committed_ppi()
    rows = []
    for metric, jkey, hkey in (("combined", "combined", "combined"), ("pass", "pass", "acceptable")):
        def jv(cfg, case):
            r = judge.get((cfg, case))
            if r is None or r[jkey] is None:
                return None
            return float(bool(r[jkey])) if metric == "pass" else r[jkey]

        def hv(cfg, case):
            h = human.get((cfg, case))
            if h is None or h[hkey] is None:
                return None
            return float(bool(h[hkey])) if metric == "pass" else h[hkey]

        for cfg in OTHERS:
            cases = sorted({c for (k, c) in judge if k == "full"})
            f_all, cl_all = [], []
            for c in cases:
                a, b = jv("full", c), jv(cfg, c)
                if a is not None and b is not None:
                    f_all.append(a - b)
                    cl_all.append(video_of[c])
            ys, fs, cl_lab, labelled_cases = [], [], [], []
            hf, hc = [], []
            for c in cases:
                yf, yc, ff, fc = hv("full", c), hv(cfg, c), jv("full", c), jv(cfg, c)
                if None in (yf, yc, ff, fc):
                    continue
                ys.append(yf - yc)
                fs.append(ff - fc)
                cl_lab.append(video_of[c])
                labelled_cases.append(c)
            first = S.ppi_mean(f_all, ys, fs)
            boot = G.ppi_cluster_bootstrap(f_all, cl_all, ys, fs, cl_lab, resamples=resamples, seed=seed)
            human_only = S.paired_bootstrap_ci(ys, [0.0] * len(ys), clusters=cl_lab, resamples=resamples, seed=seed)
            judge_on_labelled = sum(fs) / len(fs)
            judge_only = S.paired_bootstrap_ci(f_all, [0.0] * len(f_all), clusters=cl_all, resamples=resamples, seed=seed)
            target = f"full minus {cfg}"
            o = old.get(("A", metric, target))
            if verify and o is not None:
                for name, got, want in (("ppi_estimate", first["estimate"], o["ppi_estimate"]), ("ppi_lo", first["lo"], o["ppi_lo"]), ("ppi_hi", first["hi"], o["ppi_hi"]),
                                        ("n_labelled", float(len(ys)), o["n_labelled"])):
                    if abs(got - float(want)) > TOL:
                        raise InputMismatch(f"{metric} {target}: recomputed {name} {got:.5f} differs from the committed ppi.csv {want}")
            rows.append({
                "metric": metric, "target": target, "n_cases_all": len(f_all), "n_videos_all": boot["videos"], "n_labelled_cases": len(ys), "labelled_videos": boot["labelled_videos"],
                "judge_mean_all": first["judge_mean_all"], "rectifier_human_minus_judge": first["rectifier"], "ppi_estimate": first["estimate"],
                "committed_ppi_lo": first["lo"], "committed_ppi_hi": first["hi"], "committed_ppi_excludes_zero": bool(first["lo"] > 0 or first["hi"] < 0),
                "video_ppi_lo": boot["lo"], "video_ppi_hi": boot["hi"], "video_ppi_excludes_zero": bool(boot["lo"] > 0 or boot["hi"] < 0), "video_ppi_undefined_resamples": boot["undefined"],
                "human_only_diff": human_only["diff"], "human_only_lo": human_only["lo"], "human_only_hi": human_only["hi"], "human_only_excludes_zero": bool(human_only["lo"] > 0 or human_only["hi"] < 0),
                "human_only_videos": human_only["units"], "judge_diff_on_labelled": judge_on_labelled,
                "judge_only_lo_video": judge_only["lo"], "judge_only_hi_video": judge_only["hi"],
                "conclusion_changes_video_vs_committed": bool(first["lo"] > 0 or first["hi"] < 0) != bool(boot["lo"] > 0 or boot["hi"] < 0),
            })
    return rows
