#!/usr/bin/env python3
"""Goal 13B step 2: the frozen retrieval ablation on the held-out videos (PREREG T2).

    extract  --collect DIR --cases FILE --out RUNDIR   private collection (items with the question text, texts/, rerank/) -> text-free pools
    needed   --collect DIR                             write needed_rerank.json (the texts still to be scored by the reranker)
    analyze  RUNDIR [--check]                          every table, from the saved pools only (one command, no network)

The configurations are the frozen T1 rows of Goal 2b (`eval/retrieval_ablation/ablation.py`, convex weights 0.7/0.3/0 as tuned on the
development videos of run b). Nothing is added or removed after the results. Statistics follow eval/dataset-v2/PREREG.md: cluster
bootstrap over videos (2,000 resamples, seed 20261218, percentile 95%), exact or 10,000-flip sign-flip over videos, exact McNemar on
Recall@5, Holm per (population, scope, metric) across the compared configurations, MDE from the between-video SD of the paired MRR
differences. The saved files carry no question or chunk text; the held-out text stays in the private collection folder.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import math
import random
import statistics
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402  (also puts eval/stats on the path)

sys.path.insert(0, str(C.REPO / "eval" / "retrieval_ablation"))
import ablation as A  # noqa: E402
import velora_stats as S  # noqa: E402
import velora_stats_ext as X  # noqa: E402

PREREG_SEED = 20261218
BOOT = 2_000
FLIPS = 10_000
SCOPES = ["reel", "mixed:4", "whole"]
RUN_B = C.REPO / "eval/results/retrieval/20261209T091937Z"
OLD_DATASET = C.REPO / "eval/rag/datasets/rag-diverse-v1.jsonl"
METRICS = [("rr", "mrr"), ("r5", "recall5"), ("r1", "recall1"), ("ndcg10", "ndcg10"), ("iou", "iou")]
TESTED_METRICS = [("rr", "mrr"), ("r5", "recall5"), ("iou", "iou")]
MIN_ROWS = 5  # PREREG: videos with at least this many answered rows form the headline unit
SPOT = {"strict": (3, 60), "any": (9, 60)}


# ---------------------------------------------------------------------------------------------------------------- extract

def gz_write_jsonl(path: Path, rows) -> None:
    with open(path, "wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as f:  # no name or time in the header: same content, same bytes
        f.write(("\n".join(json.dumps(r, sort_keys=True, separators=(",", ":")) for r in rows) + "\n").encode())


def gz_read_jsonl(path: Path) -> list[dict]:
    with gzip.open(path, "rt") as f:
        return [json.loads(line) for line in f if line.strip()]


def load_collection(collect: Path) -> tuple[list[dict], dict[str, dict[str, float]]]:
    items = []
    for f in sorted((collect / "items").glob("*.json")):
        raw = json.loads(f.read_text())
        items.append({"itemId": raw["id"], **raw["result"]})
    rerank: dict[str, dict[str, float]] = {}
    if (collect / "rerank").exists():
        for f in sorted((collect / "rerank").glob("*.json")):
            raw = json.loads(f.read_text())
            rerank[raw["itemId"]] = {str(k): float(v) for k, v in raw["scores"].items()}
    return items, rerank


def frozen_configs() -> dict[str, dict]:
    """The T1 rows as run b froze them: the convex weights are the ones chosen on the development videos."""
    weights = json.loads((RUN_B / "analysis.json").read_text())["convex_weights"]
    out = {}
    for name, spec in A.CONFIGS.items():
        spec = dict(spec)
        if spec["kind"] == "convex":
            spec["weights"] = weights
        out[name] = spec
    return out


def cmd_needed(collect: Path) -> None:
    items, _ = load_collection(collect)
    configs = frozen_configs()
    need = {}
    for it in items:
        ids = set()
        for spec in configs.values():
            if spec.get("rerank"):
                ids.update(A.top_ids_for_rerank(A.rank_config(it["candidates"], spec)))
        need[it["itemId"]] = sorted(ids)
    (collect / "needed_rerank.json").write_text(json.dumps(need))
    print(f"{len(need)} items, {sum(len(v) for v in need.values())} texts to score")


def cmd_extract(collect: Path, cases_file: Path, out: Path) -> None:
    items, rerank = load_collection(collect)
    old_videos = {json.loads(l)["fixtureId"] for l in open(OLD_DATASET) if l.strip()}
    tier = {}
    for line in open(cases_file):
        if line.strip():
            r = json.loads(line)
            tier[r["id"]] = r.get("referenceTier")
    rows, missing = [], []
    for it in items:
        if it["itemId"] not in rerank:
            missing.append(it["itemId"])
        rows.append({
            "itemId": it["itemId"], "caseId": it["caseId"], "scope": it["scope"], "fixtureId": it["fixtureId"], "type": it["type"],
            "datasetSplit": it["datasetSplit"], "durationBand": it["durationBand"], "language": it["language"], "crossLingual": it["crossLingual"],
            "goldReelId": it["goldReelId"], "gold": it["gold"], "embedding": it["embedding"], "indexVersions": it["indexVersions"],
            "keywordQueryMode": it["keywordQueryMode"], "queryFrom": it["queryFrom"], "referenceTier": tier.get(it["caseId"]),
            "cohort": "old_heldout" if it["fixtureId"] in old_videos else "new", "candidates": it["candidates"],
        })
    out.mkdir(parents=True, exist_ok=True)
    gz_write_jsonl(out / "pools.jsonl.gz", sorted(rows, key=lambda r: r["itemId"]))
    gz_write_jsonl(out / "rerank.jsonl.gz", [{"itemId": k, "scores": v} for k, v in sorted(rerank.items())])
    print(f"{len(rows)} pools, {len(rerank)} rerank files, {len(missing)} pools without rerank scores")


# ---------------------------------------------------------------------------------------------------------------- analysis

def load_saved(run: Path):
    items = gz_read_jsonl(run / "pools.jsonl.gz")
    rerank = {r["itemId"]: {str(k): float(v) for k, v in r["scores"].items()} for r in gz_read_jsonl(run / "rerank.jsonl.gz")}
    return items, rerank


def load_old9():
    """The nine test videos of run b (Goal 2b, development split), scored with the same frozen configurations."""
    items, rerank = [], {}
    split = json.loads((RUN_B / "split.json").read_text())
    test = set(split["test"])
    tier = {json.loads(l)["id"]: json.loads(l).get("referenceTier") for l in open(OLD_DATASET) if l.strip()}
    for f in sorted((RUN_B / "items").glob("*.json")):
        raw = json.loads(f.read_text())
        r = raw["result"]
        if r["fixtureId"] not in test:
            continue
        items.append({"itemId": raw["id"], "caseId": r["caseId"], "scope": r["scope"], "fixtureId": r["fixtureId"], "type": r["type"],
                      "durationBand": r["durationBand"], "goldReelId": r["goldReelId"], "gold": r["gold"], "referenceTier": tier.get(r["caseId"]),
                      "cohort": "old9", "candidates": r["candidates"]})
    for f in sorted((RUN_B / "rerank").glob("*.json")):
        raw = json.loads(f.read_text())
        rerank[raw["itemId"]] = {str(k): float(v) for k, v in raw["scores"].items()}
    return items, rerank


def evaluate_all(items, rerank, configs):
    res = {}
    for it in items:
        for name, spec in configs.items():
            m = A.evaluate_item(it, name, spec, rerank.get(it["itemId"]))
            if m is None:
                raise SystemExit(f"missing rerank scores for {it['itemId']} ({name}); run the rerank step first")
            res[(name, it["itemId"])] = m
    return res


def pop_items(items, which):
    if which == "old9":
        return [i for i in items if i["cohort"] == "old9"]
    if which == "old_heldout":
        return [i for i in items if i["cohort"] == "old_heldout"]
    if which == "new":
        return [i for i in items if i["cohort"] == "new"]
    if which == "pooled":
        return [i for i in items if i["cohort"] in ("old_heldout", "new")]
    raise ValueError(which)


def rows_per_video(sub):
    """Answered rows per video, counted once per question (the reel-scope items)."""
    n = defaultdict(int)
    for it in sub:
        if it["scope"] == "reel":
            n[it["fixtureId"]] += 1
    return n


def video_means(values, clusters):
    return X.cluster_means(values, clusters)


def boot_ci(values, clusters, equal_video_weight=False):
    """Mean with a video-level percentile bootstrap (2,000 resamples, seed 20261218)."""
    if not equal_video_weight:
        r = S.paired_bootstrap_ci(values, [0.0] * len(values), resamples=BOOT, seed=PREREG_SEED, clusters=clusters)
        return r["diff"], r["lo"], r["hi"]
    vm = list(video_means(values, clusters).values())
    r = S.paired_bootstrap_ci(vm, [0.0] * len(vm), resamples=BOOT, seed=PREREG_SEED)
    return r["diff"], r["lo"], r["hi"]


def metric_vec(res, name, sub, metric):
    return [res[(name, it["itemId"])][metric] for it in sub]


def fmt(v, lo, hi, d=3):
    return f"{v:.{d}f} [{lo:.{d}f}, {hi:.{d}f}]"


def table_for(res, sub, configs, population, notes):
    out = []
    for scope in SCOPES:
        s = [it for it in sub if it["scope"] == scope]
        if not s:
            continue
        counts = rows_per_video(s) if scope == "reel" else None
        cl = [it["fixtureId"] for it in s]
        enough = {v for v, n in rows_per_video([i for i in sub if i["scope"] == "reel"]).items() if n >= MIN_ROWS}
        for name in configs:
            row = {"population": population, "scope": scope, "config": name, "n_questions": len(s), "n_videos": len(set(cl)),
                   "n_videos_5plus": len(enough & set(cl)), "note": notes.get(name, "")}
            for m, label in METRICS:
                vals = metric_vec(res, name, s, m)
                v, lo, hi = boot_ci(vals, cl)
                row.update({label: round(v, 4), f"{label}_lo": round(lo, 4), f"{label}_hi": round(hi, 4)})
                s5 = [(x, c) for x, c in zip(vals, cl) if c in enough]
                if s5:
                    v5, lo5, hi5 = boot_ci([x for x, _ in s5], [c for _, c in s5], equal_video_weight=True)
                    row.update({f"{label}_video_mean": round(v5, 4), f"{label}_video_mean_lo": round(lo5, 4), f"{label}_video_mean_hi": round(hi5, 4)})
            out.append(row)
    return out


def comparisons(res, sub, configs, population, skip):
    rows, families = [], defaultdict(list)
    for scope in SCOPES:
        s = [it for it in sub if it["scope"] == scope]
        if not s:
            continue
        cl = [it["fixtureId"] for it in s]
        enough = {v for v, n in rows_per_video([i for i in sub if i["scope"] == "reel"]).items() if n >= MIN_ROWS}
        for name in configs:
            if name == A.BASELINE or name in skip:
                continue
            for m, label in TESTED_METRICS:
                a, b = metric_vec(res, name, s, m), metric_vec(res, A.BASELINE, s, m)
                d = [x - y for x, y in zip(a, b)]
                ci = S.paired_bootstrap_ci(a, b, resamples=BOOT, seed=PREREG_SEED, clusters=cl)
                sf = X.cluster_sign_flip_test(d, cl, resamples=FLIPS, seed=PREREG_SEED)
                row = {"population": population, "scope": scope, "config": name, "metric": label, "n_questions": len(s), "n_videos": len(set(cl)),
                       "diff": round(ci["diff"], 4), "lo": round(ci["lo"], 4), "hi": round(ci["hi"], 4), "p_sign_flip": sf["p"], "sign_flip_exact": sf["exact"]}
                if m == "r5":
                    t = S.mcnemar_test([x > 0 for x in a], [x > 0 for x in b])
                    row.update({"p_mcnemar": t["p"], "config_only": t["a_only"], "full_only": t["b_only"]})
                vm = X.cluster_means(d, cl)
                big = [v for c, v in vm.items() if c in enough]
                row["k_videos_5plus"] = len(big)
                row["sd_between_videos"] = round(statistics.stdev(big), 4) if len(big) > 1 else None
                row["mde"] = round(X.mde_clusters(statistics.stdev(big), len(big)), 4) if len(big) > 1 else None
                rows.append(row)
                families[(population, scope, label)].append(row)
    for fam in families.values():
        h = S.holm_correction([r["p_sign_flip"] for r in fam], alpha=0.05)
        for r, adj, rej in zip(fam, h["adjusted"], h["reject"]):
            r["p_holm"] = adj
            r["significant"] = bool(rej and (r["lo"] > 0 or r["hi"] < 0))
    return rows


def old_vs_new(res, items, config):
    """Unpaired difference of video means (new minus old held-out) with a two-sample permutation over video means (10,000)."""
    out = []
    for scope in SCOPES:
        for m, label in (("rr", "mrr"), ("r5", "recall5")):
            groups = {}
            for coh in ("old_heldout", "new"):
                s = [it for it in items if it["cohort"] == coh and it["scope"] == scope]
                enough = {v for v, n in rows_per_video([i for i in items if i["cohort"] == coh and i["scope"] == "reel"]).items() if n >= MIN_ROWS}
                vm = X.cluster_means(metric_vec(res, config, s, m), [it["fixtureId"] for it in s])
                groups[coh] = [v for c, v in vm.items() if c in enough]
            a, b = groups["new"], groups["old_heldout"]
            obs = statistics.fmean(a) - statistics.fmean(b)
            rng = random.Random(PREREG_SEED)
            pool = a + b
            hits = 0
            for _ in range(FLIPS):
                rng.shuffle(pool)
                if abs(statistics.fmean(pool[:len(a)]) - statistics.fmean(pool[len(a):])) >= abs(obs) - 1e-12:
                    hits += 1
            out.append({"config": config, "scope": scope, "metric": label, "new_videos": len(a), "old_heldout_videos": len(b),
                        "new_mean": round(statistics.fmean(a), 4), "old_heldout_mean": round(statistics.fmean(b), 4), "diff_new_minus_old": round(obs, 4),
                        "p_permutation": (1 + hits) / (1 + FLIPS)})
    return out


def tier_rows(res, sub, name):
    out = []
    for scope in SCOPES:
        for tier in ("manual", "auto-caption", "indexed", "all"):
            s = [it for it in sub if it["scope"] == scope and (tier == "all" or it.get("referenceTier") == tier)]
            if not s:
                continue
            cl = [it["fixtureId"] for it in s]
            row = {"config": name, "scope": scope, "tier": tier, "n_questions": len(s), "n_videos": len(set(cl))}
            for m, label in (("rr", "mrr"), ("r5", "recall5")):
                v, lo, hi = boot_ci(metric_vec(res, name, s, m), cl)
                row.update({label: round(v, 4), f"{label}_lo": round(lo, 4), f"{label}_hi": round(hi, 4)})
            out.append(row)
    return out


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        path.write_text("")
        return
    fields = list(dict.fromkeys(k for r in rows for k in r))
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)


def spot_check_lines() -> list[str]:
    out = []
    for label, (k, n) in (("strict (wrong)", SPOT["strict"]), ("any (wrong or fixable)", SPOT["any"])):
        w = S.wilson_interval(k, n)
        out.append(f"{label}: {k}/{n} = {k / n:.3f}, Wilson 95% [{w['lo']:.3f}, {w['hi']:.3f}]")
    return out


def cmd_analyze(run: Path, check: bool = False) -> None:
    out_dir = run if not check else run / "_check"
    out_dir.mkdir(parents=True, exist_ok=True)
    configs = frozen_configs()
    items, rerank = load_saved(run)
    old9_items, old9_rerank = load_old9()
    res = evaluate_all(items, rerank, configs)
    res9 = evaluate_all(old9_items, old9_rerank, configs)
    res.update(res9)
    all_items = items + old9_items
    uninf = A.uninformative_configs([i for i in items if i["scope"] != "x"], configs)
    notes = {n: (f"identical to {s['identical_to']} by construction" if s.get("identical_to") else (f"uninformative: {uninf[n]}" if n in uninf else "")) for n, s in configs.items()}
    skip = {n for n, s in configs.items() if s.get("identical_to")} | set(uninf)

    pops = ["old9", "old_heldout", "new", "pooled"]
    tables, comps = [], []
    for p in pops:
        sub = pop_items(all_items, p)
        tables += table_for(res, sub, configs, p, notes)
        comps += comparisons(res, sub, configs, p, skip)
    # descriptive sensitivity: the pooled set without the question type "detail" (DEVIATIONS.md: fewer than 44 videos, so no tests)
    sens_sub = [i for i in pop_items(all_items, "pooled") if i["type"] != "detail"]
    sens = table_for(res, sens_sub, configs, "pooled_without_detail", notes)
    sens_counts = rows_per_video(sens_sub)
    sens_k = sum(1 for n in sens_counts.values() if n >= MIN_ROWS)
    sens_note = {"questions": len({i["caseId"] for i in sens_sub}), "videos_with_rows": len(sens_counts), "videos_with_5plus_rows": sens_k, "descriptive_only": sens_k < 44}

    # headline numbers for the targets
    pooled = pop_items(all_items, "pooled")
    reel = [i for i in pooled if i["scope"] == "reel"]
    heads = {}
    for p in ("old_heldout", "new", "pooled"):
        sub = [i for i in pop_items(all_items, p) if i["scope"] == "reel"]
        enough = {v for v, n in rows_per_video(sub).items() if n >= MIN_ROWS}
        cl = [i["fixtureId"] for i in sub]
        vals = metric_vec(res, "full", sub, "r5")
        sel = [(x, c) for x, c in zip(vals, cl) if c in enough]
        vm, vlo, vhi = boot_ci([x for x, _ in sel], [c for _, c in sel], equal_video_weight=True)
        qm, qlo, qhi = boot_ci(vals, cl)
        heads[p] = {"videos_5plus": len(enough), "videos": len(set(cl)), "questions": len(sub), "recall5_reel_video_mean": [vm, vlo, vhi], "recall5_reel_per_question": [qm, qlo, qhi]}
    rr_cmp = [r for r in comps if r["population"] == "pooled" and r["scope"] == "reel" and r["config"] == "no_reranker" and r["metric"] == "mrr"]
    mde = {"observed": rr_cmp[0]["mde"] if rr_cmp else None, "k": rr_cmp[0]["k_videos_5plus"] if rr_cmp else None, "sd": rr_cmp[0]["sd_between_videos"] if rr_cmp else None}
    if mde["k"]:
        mde["prereg_sd_0.1144"] = round(X.mde_clusters(0.1144, mde["k"]), 4)
    ovn = old_vs_new(res, items, "full")
    tiers = tier_rows(res, [i for i in pooled], "full")

    per_video = []
    for p in ("pooled",):
        for scope in SCOPES:
            s = [i for i in pop_items(all_items, p) if i["scope"] == scope]
            cl = [i["fixtureId"] for i in s]
            mr = X.cluster_means(metric_vec(res, "full", s, "rr"), cl)
            r5 = X.cluster_means(metric_vec(res, "full", s, "r5"), cl)
            cnt = rows_per_video([i for i in pooled if i["scope"] == "reel"])
            for v in mr:
                per_video.append({"video": v, "cohort": next(i["cohort"] for i in s if i["fixtureId"] == v), "scope": scope, "answered_rows": cnt[v], "full_mrr": round(mr[v], 4), "full_recall5": round(r5[v], 4)})

    write_csv(out_dir / "table.csv", tables)
    write_csv(out_dir / "comparisons.csv", comps)
    write_csv(out_dir / "sensitivity_without_detail.csv", sens)
    write_csv(out_dir / "old_vs_new.csv", ovn)
    write_csv(out_dir / "by_reference_tier.csv", tiers)
    write_csv(out_dir / "per_video_full.csv", per_video)
    summary = {"configs": list(configs), "convex_weights": configs["convex_tuned"]["weights"], "bootstrap": {"resamples": BOOT, "seed": PREREG_SEED}, "sign_flips": FLIPS,
               "headline_full": heads, "mde_paired_mrr_reranker_pooled_reel": mde, "sensitivity_without_detail": sens_note, "spot_check": spot_check_lines(),
               "cohorts": {p: {"questions": len({i["caseId"] for i in pop_items(all_items, p)}), "videos": len({i["fixtureId"] for i in pop_items(all_items, p)})} for p in pops},
               "uninformative": uninf, "identical_by_construction": [n for n, s in configs.items() if s.get("identical_to")],
               "index_versions": sorted({v for i in items for v in i.get("indexVersions", [])}), "embedding": sorted({json.dumps(i["embedding"], sort_keys=True) for i in items})}
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=1, sort_keys=True))
    if check:
        bad = [f.name for f in sorted(out_dir.glob("*")) if not (run / f.name).exists() or (run / f.name).read_bytes() != f.read_bytes()]
        for f in out_dir.glob("*"):
            f.unlink()
        out_dir.rmdir()
        if bad:
            raise SystemExit(f"outputs differ from the committed files: {bad}")
        print("analysis reproduces the committed outputs")
    else:
        print(json.dumps({"headline_full": heads, "mde": mde, "sensitivity": sens_note}, indent=1))


def cmd_manifest(run: Path, collect: Path, started: str) -> None:
    """The run manifest (passes eval/lib/check-run.cjs): flags of the collection, the frozen configuration, hashes of every saved input and output."""
    run = run.resolve()
    cm = json.loads((collect / "manifest.json").read_text())
    (run / "collection_manifest.json").write_text(json.dumps(cm, indent=1) + "\n")
    configs = frozen_configs()
    outputs = sorted(f.name for f in run.iterdir() if f.is_file() and f.name != "manifest.json")
    summary = json.loads((run / "summary.json").read_text())
    C.write_manifest(
        run, goal="retrieval-v3 (Goal 13B step 2: the frozen retrieval ablation on the held-out videos)", command=f"python3 -B eval/stats-13b/retrieval13b.py analyze {run.relative_to(C.REPO)}", started=started,
        flags={"split": "heldout", "finalHeldout": True, "scopes": SCOPES, "keywordQueryMode": cm["flags"]["keywordQueryMode"], "poolPerBranch": cm["flags"]["poolPerBranch"], "resultLimit": cm["flags"]["resultLimit"],
               "querySource": cm["flags"]["querySource"], "configs": {n: {k: v for k, v in s.items()} for n, s in configs.items()}, "convexWeightsFrozenFrom": "eval/results/retrieval/20261209T091937Z/analysis.json",
               "bootstrap": {"resamples": BOOT, "seed": PREREG_SEED}, "signFlips": FLIPS, "minRowsPerVideo": MIN_ROWS, "productionChange": "none: side indexer on its own broker with a read-only database session, per-request fusion override only"},
        models={"embedding": f"production BGE-M3 ({summary['embedding'][0]})", "reranker": "production reranker through ai.rerank_texts (model id not reported by the RPC)"},
        dataset_files=[run / "pools.jsonl.gz", run / "rerank.jsonl.gz", OLD_DATASET, RUN_B / "analysis.json", run / "collection_manifest.json"],
        inputs={"run_b_items": C.tree_sha(RUN_B / "items", "*.json"), "collection_dataset_sha256": cm["dataset"]["sha256"], "collection_reel_map_sha256": cm["flags"]["reelMapSha256"],
                "side_indexer": "image velora-reel-indexing-ablation:faeb8799 = live image 67679ba0 with dist/apps/reel-indexing-service/main.js built from this branch; removed after the run"},
        outputs=outputs, counts={"pools": cm["counts"]["done"], "questions": summary["cohorts"]["pooled"]["questions"], "videos_pooled": summary["cohorts"]["pooled"]["videos"]})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extract"); e.add_argument("--collect", type=Path, required=True); e.add_argument("--cases", type=Path, required=True); e.add_argument("--out", type=Path, required=True)
    n = sub.add_parser("needed"); n.add_argument("--collect", type=Path, required=True)
    a = sub.add_parser("analyze"); a.add_argument("run", type=Path); a.add_argument("--check", action="store_true")
    m = sub.add_parser("manifest"); m.add_argument("run", type=Path); m.add_argument("--collect", type=Path, required=True); m.add_argument("--started", default=None)
    args = ap.parse_args(argv)
    if args.cmd == "extract":
        cmd_extract(args.collect, args.cases, args.out)
    elif args.cmd == "needed":
        cmd_needed(args.collect)
    elif args.cmd == "manifest":
        cmd_manifest(args.run, args.collect, args.started or C.now_iso())
    else:
        cmd_analyze(args.run, args.check)
    return 0


if __name__ == "__main__":
    sys.exit(main())
