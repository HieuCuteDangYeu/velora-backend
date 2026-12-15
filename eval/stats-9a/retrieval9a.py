"""Goal 9A, items 1 to 3: video-level tests, clustering and power for retrieval run b.

Reads the run's items and rerank scores through the same code that wrote comparisons.csv (eval/retrieval_ablation/analyze.py),
recomputes the original bootstrap intervals and p-values and refuses to go on unless they equal the committed comparisons.csv.
"""
from __future__ import annotations

import csv
import json
import math
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "eval" / "retrieval_ablation"))
sys.path.insert(0, str(REPO / "eval" / "stats"))

import ablation as A  # noqa: E402
import analyze as AN  # noqa: E402
import velora_stats as S  # noqa: E402
import velora_stats_ext as X  # noqa: E402

METRIC_KEY = {"mrr": "rr", "recall5": "r5"}
ORIG_TEST = {"mrr": "permutation_rr", "recall5": "mcnemar_recall5"}
FOCUS_CONFIGS = ("no_reranker", "rrf_k10", "no_keyword_branch")
MDE_VIDEOS = (9, 22, 40, 60)
MDE_TARGETS = (0.03, 0.02)
TOL = 1e-9


class InputMismatch(Exception):
    pass


def load(run_dir: Path):
    """-> dict(items, kept, kept_test, results, test_set, committed comparison rows) rebuilt the way analyze.py does."""
    items, rerank = AN.load_run(run_dir)
    meta = json.loads((run_dir / "analysis.json").read_text())
    split = json.loads((run_dir / "split.json").read_text())
    test_set = set(split["test"])
    if set(split["test"]) != set(meta["split"]["test"]):
        raise InputMismatch("split.json and analysis.json disagree about the test videos")
    configs = AN.configs_for(meta["stage"], meta["convex_weights"])
    results, missing = AN.evaluate(items, rerank, configs, test_set)
    drop = set(missing)
    kept = [it for it in items if it["itemId"] not in drop]
    kept_test = [it for it in kept if it["fixtureId"] in test_set]
    with (run_dir / "comparisons.csv").open() as fh:
        committed = list(csv.DictReader(fh))
    return {"items": items, "kept": kept, "kept_test": kept_test, "results": results, "test_set": test_set, "committed": committed,
            "configs": configs, "meta": meta, "dropped": len(drop)}


def _population_items(data: dict, population: str, scope: str) -> list[dict]:
    pool = data["kept_test"] if population == "test" else data["kept"]
    return [it for it in pool if it["scope"] == scope]


def _vec(data: dict, config: str, items: list[dict], key: str) -> list[float]:
    return [data["results"][(config, it["itemId"])][key] for it in items]


def _same(a: float, b: float) -> bool:
    return abs(a - b) <= TOL * max(1.0, abs(a), abs(b))


# ------------------------------------------------------------------ item 1


def cluster_comparisons(data: dict, *, resamples: int, seed: int, verify: bool = True) -> list[dict]:
    """verify=True (the default) refuses to go on unless every recomputed value equals the committed comparisons.csv row;
    only a reduced-resample test run turns it off, because its intervals cannot match."""
    rows = []
    for c in data["committed"]:
        pop, scope, config, metric = c["population"], c["scope"], c["config"], c["metric"]
        sub = _population_items(data, pop, scope)
        clusters = [it["fixtureId"] for it in sub]
        key = METRIC_KEY[metric]
        a, b = _vec(data, config, sub, key), _vec(data, "full", sub, key)
        diffs = [x - y for x, y in zip(a, b)]
        ci = S.paired_bootstrap_ci(a, b, resamples=resamples, clusters=clusters, seed=seed)
        if metric == "mrr":
            orig = S.paired_permutation_test(a, b, resamples=resamples)
        else:
            orig = S.mcnemar_test([x > 0 for x in a], [x > 0 for x in b])
        # the reconstruction must reproduce the committed row before anything new is trusted
        for name, got, want in () if not verify else (("diff_vs_full", round(ci["diff"], 4), float(c["diff_vs_full"])), ("diff_lo", round(ci["lo"], 4), float(c["diff_lo"])),
                                ("diff_hi", round(ci["hi"], 4), float(c["diff_hi"])), ("p", orig["p"], float(c["p"]))):
            if not _same(got, want):
                raise InputMismatch(f"{pop}/{scope}/{config}/{metric}: recomputed {name} {got} differs from the committed {want}")
        if verify and (int(c["n_questions"]) != len(sub) or int(c["n_videos"]) != len(set(clusters))):
            raise InputMismatch(f"{pop}/{scope}/{config}/{metric}: item counts differ from comparisons.csv")
        flip = X.cluster_sign_flip_test(diffs, clusters, resamples=resamples, seed=seed, weights="observations")
        flip_v = X.cluster_sign_flip_test(diffs, clusters, resamples=resamples, seed=seed, weights="clusters")
        per = X.per_cluster_direction(a, b, clusters, min_n=1)
        rows.append({
            "population": pop, "scope": scope, "config": config, "metric": metric, "n_questions": len(sub), "n_videos": len(set(clusters)),
            "diff_vs_full": round(ci["diff"], 4), "cluster_ci_lo": round(ci["lo"], 4), "cluster_ci_hi": round(ci["hi"], 4),
            "ci_equals_original": True,
            "orig_test": ORIG_TEST[metric], "orig_p": c["p"], "orig_p_holm": c["p_holm"], "orig_significant": c["significant"] == "True",
            "cluster_p": flip["p"], "cluster_p_exact": flip["exact"], "cluster_min_p": flip["min_p"], "cluster_nonzero_videos": flip["nonzero_clusters"],
            "cluster_p_equal_video_weights": flip_v["p"], "videos_config_better": per["better"], "videos_config_worse": per["worse"],
        })
    fams: dict[tuple, list[dict]] = {}
    for r in rows:
        fams.setdefault((r["population"], r["scope"], r["metric"]), []).append(r)
    for fam in fams.values():
        h = S.holm_correction([r["cluster_p"] for r in fam])
        hv = S.holm_correction([r["cluster_p_equal_video_weights"] for r in fam])
        for r, adj, rej, adj_v in zip(fam, h["adjusted"], h["reject"], hv["adjusted"]):
            r["cluster_p_holm"] = adj
            r["cluster_p_holm_equal_video_weights"] = adj_v
            excludes0 = r["cluster_ci_lo"] > 0 or r["cluster_ci_hi"] < 0
            r["cluster_significant"] = bool(rej and excludes0)
            r["family_size"] = len(fam)
            r["direction"] = "better" if r["diff_vs_full"] > 0 else "worse" if r["diff_vs_full"] < 0 else "same"
            if r["cluster_significant"] == r["orig_significant"]:
                r["significance_change"] = ""
            else:
                r["significance_change"] = "significant -> not significant" if r["orig_significant"] else "not significant -> significant"
    return rows


# ------------------------------------------------------------------ item 2


def icc_rows(data: dict) -> list[dict]:
    rows = []
    for pop in ("test", "all-pool-videos"):
        pool = data["kept_test"] if pop == "test" else data["kept"]
        for scope in sorted({it["scope"] for it in pool}, key=AN.scope_sort):
            sub = [it for it in pool if it["scope"] == scope]
            clusters = [it["fixtureId"] for it in sub]
            for config in data["configs"]:
                if not all((config, it["itemId"]) in data["results"] for it in sub):
                    continue
                if pop == "all-pool-videos" and data["configs"][config]["kind"] == "convex":
                    continue
                r = X.icc_oneway(_vec(data, config, sub, "rr"), clusters)
                d = X.design_effect(r["icc"], r["mean_cluster_size"], r["n"])
                rows.append({"population": pop, "scope": scope, "config": config, "n_questions": r["n"], "n_videos": r["clusters"],
                             "mean_questions_per_video": round(r["mean_cluster_size"], 3), "icc": r["icc"], "icc_clipped_at_0": d["icc_clipped"],
                             "design_effect": d["design_effect"], "effective_n": d["effective_n"], "msb": r["msb"], "msw": r["msw"], "n0": r["n0"]})
    return rows


def video_rows(data: dict, *, min_questions: int = 3) -> tuple[list[dict], list[dict]]:
    """Per-video mean differences (config minus full) and the better/worse/tied counts with a sign test."""
    per_video, consistency = [], []
    for pop in ("test", "all-pool-videos"):
        pool = data["kept_test"] if pop == "test" else data["kept"]
        for scope in sorted({it["scope"] for it in pool}, key=AN.scope_sort):
            sub = [it for it in pool if it["scope"] == scope]
            clusters = [it["fixtureId"] for it in sub]
            for config in FOCUS_CONFIGS:
                for metric, key in METRIC_KEY.items():
                    a, b = _vec(data, config, sub, key), _vec(data, "full", sub, key)
                    r = X.per_cluster_direction(a, b, clusters, min_n=min_questions)
                    consistency.append({"population": pop, "scope": scope, "config": config, "metric": metric, "videos_total": len(set(clusters)),
                                        "videos_counted": r["clusters_counted"], "videos_skipped_under_min": r["clusters_skipped"], "min_questions": min_questions,
                                        "better": r["better"], "worse": r["worse"], "tied": r["tied"], "sign_test_p": r["sign_test_p"]})
                    by: dict[str, list[tuple[float, float]]] = {}
                    for cl, x, y in zip(clusters, a, b):
                        by.setdefault(cl, []).append((x, y))
                    for video in sorted(by):
                        xs, ys = zip(*by[video])
                        per_video.append({"population": pop, "scope": scope, "config": config, "metric": metric, "video": video, "n_questions": len(xs),
                                          "mean_config": round(math.fsum(xs) / len(xs), 6), "mean_full": round(math.fsum(ys) / len(ys), 6),
                                          "mean_diff": round((math.fsum(xs) - math.fsum(ys)) / len(xs), 6), "counted": len(xs) >= min_questions})
    return per_video, consistency


# ------------------------------------------------------------------ item 3


def power_rows(data: dict) -> list[dict]:
    rows = []
    for pop in ("test", "all-pool-videos"):
        pool = data["kept_test"] if pop == "test" else data["kept"]
        for scope in sorted({it["scope"] for it in pool}, key=AN.scope_sort):
            sub = [it for it in pool if it["scope"] == scope]
            clusters = [it["fixtureId"] for it in sub]
            full = _vec(data, "full", sub, "rr")
            for config in data["configs"]:
                if config == "full" or data["configs"][config].get("identical_to"):
                    continue
                if not all((config, it["itemId"]) in data["results"] for it in sub):
                    continue
                if pop == "all-pool-videos" and data["configs"][config]["kind"] == "convex":
                    continue
                d = X.cluster_means([x - y for x, y in zip(_vec(data, config, sub, "rr"), full)], clusters)
                vals = list(d.values())
                k = len(vals)
                mean = math.fsum(vals) / k
                sd = math.sqrt(math.fsum((v - mean) ** 2 for v in vals) / (k - 1))
                row = {"population": pop, "scope": scope, "config": config, "videos": k, "mean_of_video_mean_diffs": mean, "sd_between_videos": sd,
                       "mde_at_observed_videos": X.mde_clusters(sd, k)}
                for kk in MDE_VIDEOS:
                    row[f"mde_{kk}_videos"] = X.mde_clusters(sd, kk)
                for t in MDE_TARGETS:
                    row[f"videos_for_mde_{str(t).replace('.', '')}"] = X.clusters_needed(sd, t)
                rows.append(row)
    return rows


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        raise ValueError(f"no rows for {path.name}")
    cols = list(rows[0])
    for r in rows:
        for c in r:
            if c not in cols:
                cols.append(c)
    with path.open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)
