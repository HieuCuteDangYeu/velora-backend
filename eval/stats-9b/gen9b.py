"""Goal 9B item 1: video-level tests for every comparison of the generation ablation (run 20261209T163918Z), ICC and per-category results."""
from __future__ import annotations

import csv
import math

from common9b import (CONFIG_ORDER, RESAMPLES, RUN_4B, SEED, InputMismatch, X, S, analyze_module, score_records_4b)

TOL = 6e-5  # comparisons.csv keeps four decimals
AN = analyze_module()


def load_committed() -> list[dict]:
    with open(RUN_4B / "comparisons.csv", newline="", encoding="utf8") as fh:
        return list(csv.DictReader(fh))


def _derived(r: dict) -> dict:
    """The per-case values analyze.py compares (same transformation, copied from run())."""
    c = r.get("citation") or {}
    r = dict(r)
    r["gold_overlap_all"], r["best_iou_all"] = c.get("goldOverlapShare"), c.get("bestGoldIou")
    t = r["namesTimeRange"]
    r["gold_overlap_trivial"] = c.get("goldOverlapShare") if t else None
    r["best_iou_trivial"] = c.get("bestGoldIou") if t else None
    r["gold_overlap_nontrivial"] = c.get("goldOverlapShare") if not t else None
    r["best_iou_nontrivial"] = c.get("bestGoldIou") if not t else None
    r["nugget_recall"] = r.get("nuggetRecall")
    r["abstained"] = 1 if r["abstained"] else 0
    r["pass"] = None if r.get("pass") is None else (1 if r["pass"] else 0)
    return r


def specs():
    """(population, row filter, scope, metric, kind) in the order analyze.py builds them (has_nuggets is true for run b)."""
    content, visual = AN.CONTENT, "VISUAL questions (SCENE_DESCRIPTION)"
    cit = ["gold_overlap_all", "best_iou_all", "gold_overlap_nontrivial", "best_iou_nontrivial", "gold_overlap_trivial", "best_iou_trivial"]
    out = []
    for pop, keep in ((content, lambda r: True), (visual, lambda r: r["bucket"] == "VISUAL")):
        out += [(pop, keep, "judged", "combined", "numeric"), (pop, keep, "judged", "pass", "binary"), (pop, keep, "judged", "faithfulness", "numeric"),
                (pop, keep, "judged", "nugget_recall", "numeric")]
        out += [(pop, keep, "judged", m, "numeric") for m in cit]
    ctype = lambda t: (lambda r: r["answerType"] == t)  # noqa: E731
    out += [("content questions: false abstention (abstained although the answer is in the video)", lambda r: True, "judged", "abstained", "binary"),
            ("ABSTENTION cases: abstention recall", ctype("ABSTENTION"), "all", "abstained", "binary"),
            ("ACCESS_DENIAL: ended in refusal", ctype("ACCESS_DENIAL"), "all", "abstained", "binary"),
            ("CLARIFICATION: ended in refusal", ctype("CLARIFICATION"), "all", "abstained", "binary")]
    return out


def cluster_comparisons(recs: list[dict], committed: list[dict], *, resamples: int = RESAMPLES, seed: int = SEED, verify: bool = True) -> list[dict]:
    configs = [c for c in CONFIG_ORDER if any(r["config"] == c for r in recs)]
    by_cfg = {c: [r for r in recs if r["config"] == c] for c in configs}
    judged = {c: [r for r in by_cfg[c] if r["judgedType"]] for c in configs}
    rows: list[dict] = []
    for pop, keep, scope, metric, kind in specs():
        full_rows = [_derived(r) for r in (judged["full"] if scope == "judged" else by_cfg["full"]) if keep(r)]
        fam = []
        for c in configs:
            if c == "full":
                continue
            cfg_rows = [_derived(r) for r in (judged[c] if scope == "judged" else by_cfg[c]) if keep(r)]
            f = {r["caseId"]: r for r in full_rows}
            pairs = [(r, f[r["caseId"]]) for r in cfg_rows if r["caseId"] in f and r.get(metric) is not None and f[r["caseId"]].get(metric) is not None]
            if len(pairs) < 2:
                continue
            a = [float(p[0][metric]) for p in pairs]
            b = [float(p[1][metric]) for p in pairs]
            clusters = [p[0].get("cluster", p[0]["caseId"]) for p in pairs]
            diffs = [x - y for x, y in zip(a, b)]
            ci = S.paired_bootstrap_ci(a, b, resamples=resamples, clusters=clusters, seed=seed)
            if kind == "binary":
                orig = S.mcnemar_test([bool(x) for x in a], [bool(x) for x in b])
                orig_test = "McNemar exact"
            else:
                orig = S.paired_permutation_test(a, b, resamples=resamples)
                orig_test = "sign-flip permutation" + ("" if orig["exact"] else " (Monte Carlo)")
            flip = X.cluster_sign_flip_test(diffs, clusters, resamples=resamples, seed=seed, weights="observations")
            flip_v = X.cluster_sign_flip_test(diffs, clusters, resamples=resamples, seed=seed, weights="clusters")
            per = X.per_cluster_direction(a, b, clusters, min_n=1)
            fam.append({"population": pop, "metric": metric, "config": c, "kind": kind, "n_cases": len(pairs), "n_videos": ci["units"],
                        "diff_vs_full": ci["diff"], "cluster_ci_lo": ci["lo"], "cluster_ci_hi": ci["hi"], "orig_test": orig_test, "orig_p": orig["p"],
                        "cluster_p": flip["p"], "cluster_p_exact": flip["exact"], "cluster_nonzero_videos": flip["nonzero_clusters"], "cluster_min_p": flip["min_p"],
                        "cluster_p_equal_video_weights": flip_v["p"], "videos_config_better": per["better"], "videos_config_worse": per["worse"],
                        "videos_tied": per["tied"], "note": AN.UNINFORMATIVE.get(c, "")})
        if not fam:
            continue
        h = S.holm_correction([r["orig_p"] for r in fam])
        hc = S.holm_correction([r["cluster_p"] for r in fam])
        hv = S.holm_correction([r["cluster_p_equal_video_weights"] for r in fam])
        for r, ho, hca, hva in zip(fam, h["adjusted"], hc["adjusted"], hv["adjusted"]):
            r["orig_p_holm"] = ho
            r["orig_significant"] = bool(ho < 0.05 and (r["cluster_ci_lo"] > 0 or r["cluster_ci_hi"] < 0))
            r["cluster_p_holm"] = hca
            r["cluster_p_holm_equal_video_weights"] = hva
            r["cluster_significant"] = bool(hca < 0.05 and (r["cluster_ci_lo"] > 0 or r["cluster_ci_hi"] < 0))
            r["family_size"] = len(fam)
            r["direction"] = "higher than full" if r["diff_vs_full"] > 0 else "lower than full" if r["diff_vs_full"] < 0 else "same"
            r["significance_change"] = ("" if r["cluster_significant"] == r["orig_significant"]
                                        else "significant -> not significant" if r["orig_significant"] else "not significant -> significant")
        rows += fam
    if verify:
        _verify(rows, committed)
    return rows


def _verify(rows: list[dict], committed: list[dict]) -> None:
    """Every rebuilt original must equal the committed comparisons.csv row before any new number is trusted."""
    if len(rows) != len(committed):
        raise InputMismatch(f"rebuilt {len(rows)} comparisons, comparisons.csv has {len(committed)}")
    key = lambda r: (r["population"], r["metric"], r["config"])  # noqa: E731
    mine = {key(r): r for r in rows}
    for c in committed:
        r = mine.get(key(c))
        if r is None:
            raise InputMismatch(f"comparison {key(c)} is missing from the rebuild")
        for name, got, want in (("n", r["n_cases"], int(c["n"])), ("videos", r["n_videos"], int(c["videos"])), ("diff", r["diff_vs_full"], float(c["diff"])),
                                ("lo", r["cluster_ci_lo"], float(c["lo"])), ("hi", r["cluster_ci_hi"], float(c["hi"])), ("p", r["orig_p"], float(c["p"])),
                                ("p_holm", r["orig_p_holm"], float(c["p_holm"]))):
            if abs(got - want) > TOL:
                raise InputMismatch(f"{key(c)}: recomputed {name} {got:.6f} differs from the committed {want}")
        if r["orig_significant"] != (c["significant"] == "True"):
            raise InputMismatch(f"{key(c)}: significance differs from comparisons.csv")


# ------------------------------------------------------------------ ICC


def icc_rows(recs: list[dict]) -> list[dict]:
    configs = [c for c in CONFIG_ORDER if any(r["config"] == c for r in recs)]
    judged = {c: {r["caseId"]: r for r in recs if r["config"] == c and r["judgedType"] and r.get("combined") is not None} for c in configs}
    rows = []
    for c in configs:
        cases = sorted(judged[c])
        vals = [judged[c][k]["combined"] for k in cases]
        cl = [judged[c][k]["cluster"] for k in cases]
        rows.append(_icc_row(f"{c} combined score", c, vals, cl))
        if c != "full":
            both = [k for k in cases if k in judged["full"]]
            rows.append(_icc_row(f"full minus {c}, combined difference per case", c, [judged["full"][k]["combined"] - judged[c][k]["combined"] for k in both],
                                 [judged[c][k]["cluster"] for k in both]))
    return rows


def _icc_row(label: str, config: str, vals: list[float], clusters: list) -> dict:
    r = X.icc_oneway(vals, clusters)
    d = X.design_effect(r["icc"], r["mean_cluster_size"], r["n"])
    return {"quantity": label, "config": config, "n_cases": r["n"], "n_videos": r["clusters"], "mean_cases_per_video": r["mean_cluster_size"], "icc": r["icc"],
            "design_effect": d["design_effect"], "effective_n": d["effective_n"], "msb": r["msb"], "msw": r["msw"]}


# ------------------------------------------------------------------ per category (exploratory)


def category_rows(recs: list[dict], *, resamples: int = RESAMPLES, seed: int = SEED) -> list[dict]:
    configs = [c for c in CONFIG_ORDER if any(r["config"] == c for r in recs) and c != "no_reranker"]
    judged = {c: {r["caseId"]: r for r in recs if r["config"] == c and r["judgedType"] and r.get("combined") is not None} for c in configs}
    rows = []
    for grouping, field in (("question type (answerType)", "answerType"), ("evidence bucket", "bucket")):
        cats = sorted({r[field] for r in judged["full"].values()})
        for cat in cats:
            full = {k: r for k, r in judged["full"].items() if r[field] == cat}
            for c in configs:
                mine = {k: judged[c][k] for k in full if k in judged[c]}
                keys = sorted(mine)
                if len(keys) < 2:
                    continue
                a = [mine[k]["combined"] for k in keys]
                b = [full[k]["combined"] for k in keys]
                cl = [mine[k]["cluster"] for k in keys]
                ci_cfg = S.paired_bootstrap_ci(a, [0.0] * len(a), clusters=cl, resamples=resamples, seed=seed)
                row = {"grouping": grouping, "category": cat, "config": c, "n_cases": len(keys), "n_videos": ci_cfg["units"], "config_mean": ci_cfg["diff"],
                       "config_lo": ci_cfg["lo"], "config_hi": ci_cfg["hi"], "full_mean": sum(b) / len(b)}
                if c != "full":
                    ci = S.paired_bootstrap_ci(a, b, clusters=cl, resamples=resamples, seed=seed)
                    flip = X.cluster_sign_flip_test([x - y for x, y in zip(a, b)], cl, resamples=resamples, seed=seed)
                    row.update(diff_vs_full=ci["diff"], diff_lo=ci["lo"], diff_hi=ci["hi"], cluster_p_unadjusted=flip["p"],
                               ci_excludes_zero=bool(ci["lo"] > 0 or ci["hi"] < 0), few_videos=ci["units"] < 5)
                row["status"] = "exploratory: unplanned subgroup, no multiplicity control" + ("; fewer than 5 videos" if ci_cfg["units"] < 5 else "")
                rows.append(row)
    return rows
