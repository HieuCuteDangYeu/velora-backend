#!/usr/bin/env python3
"""Analyse a retrieval-ablation run directory (written by collect.cjs) into tables, tests and a plot.

    python3 eval/retrieval_ablation/analyze.py eval/results/retrieval/<timestamp> [--stage production|retrieval]

Reads  items/*.json (one candidate pool per question and scope) and rerank/*.json (reranker scores).
Writes table.csv, table_all_videos.csv, table_content_only.csv, temporal.csv, comparisons.csv,
convex_grid.csv, convex_sensitivity.svg, split.json, analysis.json, summary.md, needed_rerank.json.

Statistics: cluster bootstrap over videos (10,000 resamples, fixed seed) for every interval; McNemar on
Recall@5 hits and a paired sign-flip permutation test on reciprocal rank for every configuration vs full,
Holm-corrected within each (population, scope, test) family. p-values treat questions as independent while
the intervals respect the video clustering, so a result counts as significant only when both agree.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "stats"))

import ablation as A  # noqa: E402
import velora_stats as S  # noqa: E402

SCOPE_ORDER = ["reel", "mixed:4", "whole"]
RESAMPLES = 10_000
CONTENT_TYPES = {"detail", "chapter"}
ALPHA = 0.05
METRIC_LABEL = {"rr": "mrr", "r1": "recall1", "r5": "recall5", "ndcg10": "ndcg10", "hit30": "hit30"}


# ------------------------------------------------------------------ loading


def load_run(run_dir: Path) -> tuple[list[dict], dict[str, dict[str, float]]]:
    items = []
    for f in sorted((run_dir / "items").glob("*.json")):
        raw = json.loads(f.read_text())
        items.append({"itemId": raw["id"], **raw["result"]})
    rerank: dict[str, dict[str, float]] = {}
    rdir = run_dir / "rerank"
    if rdir.exists():
        for f in sorted(rdir.glob("*.json")):
            raw = json.loads(f.read_text())
            rerank[raw["itemId"]] = {str(k): float(v) for k, v in raw["scores"].items()}
    for it in items:
        if it.get("datasetSplit") != "dev":
            raise SystemExit(f"item {it['itemId']} is not from the dev split; held-out rows must not be analysed here")
    return items, rerank


def scope_sort(scope: str) -> int:
    return SCOPE_ORDER.index(scope) if scope in SCOPE_ORDER else len(SCOPE_ORDER)


# ------------------------------------------------------------------ evaluation


def configs_for(stage: str, convex_weights: dict | None) -> dict[str, dict]:
    out = {}
    for name, spec in A.CONFIGS.items():
        spec = dict(spec)
        if spec["kind"] == "convex":
            spec["weights"] = convex_weights
        if stage == "retrieval":
            spec["rerank"] = False
        out[name] = spec
    return out


def evaluate(items, rerank, configs, convex_population):
    """-> {(config, item_id): metrics}, missing {item_id: [config,...]}. convex only on `convex_population` videos."""
    results, missing = {}, defaultdict(list)
    for it in items:
        for name, spec in configs.items():
            if spec["kind"] == "convex" and it["fixtureId"] not in convex_population:
                continue
            m = A.evaluate_item(it, name, spec, rerank.get(it["itemId"]))
            if m is None:
                missing[it["itemId"]].append(name)
            else:
                results[(name, it["itemId"])] = m
    return results, missing


def needed_rerank(items, configs, convex_population):
    out = {}
    for it in items:
        ids = set()
        for spec in configs.values():
            if not spec.get("rerank"):
                continue
            if spec["kind"] == "convex" and (spec["weights"] is None or it["fixtureId"] not in convex_population):
                continue
            ids.update(A.top_ids_for_rerank(A.rank_config(it["candidates"], spec)))
        if ids:
            out[it["itemId"]] = sorted(ids)
    return out


# ------------------------------------------------------------------ aggregation


def mean_ci(values, clusters):
    r = S.paired_bootstrap_ci(values, [0.0] * len(values), resamples=RESAMPLES, clusters=clusters)
    return r["diff"], r["lo"], r["hi"]


def fmt(v, lo, hi, digits=3):
    return S.format_ci(v, lo, hi, digits=digits)


def vec(results, config, items, metric):
    return [results[(config, it["itemId"])][metric] for it in items]


def table_rows(results, items, config_names, population, metrics, extra_filter=None, uninformative=None):
    rows = []
    for scope in sorted({it["scope"] for it in items}, key=scope_sort):
        sub = [it for it in items if it["scope"] == scope and (extra_filter is None or extra_filter(it))]
        for name in config_names:
            if not all((name, it["itemId"]) in results for it in sub) or not sub:
                continue
            clusters = [it["fixtureId"] for it in sub]
            row = {"config": name, "scope": scope, "population": population, "n_questions": len(sub), "n_videos": len(set(clusters))}
            for m in metrics:
                v, lo, hi = mean_ci(vec(results, name, sub, m), clusters)
                key = METRIC_LABEL.get(m, m)
                row.update({key: round(v, 4), f"{key}_lo": round(lo, 4), f"{key}_hi": round(hi, 4), f"{key}_ci": fmt(v, lo, hi)})
            row["note"] = A.CONFIGS[name].get("identical_to") and f"identical to {A.CONFIGS[name]['identical_to']} by construction" or ""
            if uninformative and name in uninformative:
                row["note"] = f"uninformative: {uninformative[name]}"
            rows.append(row)
    return rows


def comparisons(results, items, config_names, population, uninformative=()):
    rows, families = [], defaultdict(list)
    for scope in sorted({it["scope"] for it in items}, key=scope_sort):
        sub = [it for it in items if it["scope"] == scope]
        clusters = [it["fixtureId"] for it in sub]
        for name in config_names:
            if name == A.BASELINE or A.CONFIGS[name].get("identical_to") or name in uninformative:
                continue
            if not all((name, it["itemId"]) in results for it in sub) or not sub:
                continue
            for test, metric in (("mcnemar_recall5", "r5"), ("permutation_rr", "rr")):
                a, b = vec(results, name, sub, metric), vec(results, A.BASELINE, sub, metric)
                ci = S.paired_bootstrap_ci(a, b, resamples=RESAMPLES, clusters=clusters)
                if test == "mcnemar_recall5":
                    t = S.mcnemar_test([x > 0 for x in a], [x > 0 for x in b])
                    p, detail = t["p"], {"config_only": t["a_only"], "full_only": t["b_only"]}
                else:
                    t = S.paired_permutation_test(a, b, resamples=RESAMPLES)
                    p, detail = t["p"], {"nonzero_pairs": t["nonzero"], "exact": t["exact"]}
                row = {
                    "population": population, "scope": scope, "config": name, "test": test, "metric": METRIC_LABEL[metric],
                    "n_questions": len(sub), "n_videos": len(set(clusters)),
                    "diff_vs_full": round(ci["diff"], 4), "diff_lo": round(ci["lo"], 4), "diff_hi": round(ci["hi"], 4),
                    "p": p, **detail,
                }
                rows.append(row)
                families[(population, scope, test)].append(row)
    for fam in families.values():
        h = S.holm_correction([r["p"] for r in fam], alpha=ALPHA)
        for r, adj, rej in zip(fam, h["adjusted"], h["reject"]):
            r["p_holm"] = adj
            ci_excludes_zero = r["diff_lo"] > 0 or r["diff_hi"] < 0
            r["significant"] = bool(rej and ci_excludes_zero)
            r["direction"] = "better" if r["diff_vs_full"] > 0 else "worse" if r["diff_vs_full"] < 0 else "same"
    return rows


def temporal_rows(results, items, config_names, population):
    rows = []
    buckets = ["all", *A.BUCKET_ORDER]
    for scope in sorted({it["scope"] for it in items}, key=scope_sort):
        for bucket in buckets:
            sub = [it for it in items if it["scope"] == scope and (bucket == "all" or A.length_bucket(it["durationBand"]) == bucket)]
            if not sub:
                continue
            clusters = [it["fixtureId"] for it in sub]
            for name in config_names:
                if not all((name, it["itemId"]) in results for it in sub):
                    continue
                row = {"config": name, "scope": scope, "population": population, "length_bucket": bucket,
                       "n_questions": len(sub), "n_videos": len(set(clusters)),
                       "indicative": len(sub) < 15 or len(set(clusters)) < 3}
                for m, label in (("iou", "mean_iou"), ("iou_ge_03", "r1_iou_0.3"), ("iou_ge_05", "r1_iou_0.5"), ("iou_ge_07", "r1_iou_0.7")):
                    v, lo, hi = mean_ci(vec(results, name, sub, m), clusters)
                    row.update({label: round(v, 4), f"{label}_lo": round(lo, 4), f"{label}_hi": round(hi, 4), f"{label}_ci": fmt(v, lo, hi)})
                rows.append(row)
    return rows


# ------------------------------------------------------------------ output


def write_csv(path: Path, rows: list[dict]):
    if not rows:
        path.write_text("")
        return
    cols = list(dict.fromkeys(k for r in rows for k in r))
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)


def sensitivity_svg(grid_rows: list[dict], best: dict, scopes: list[str], dev_counts: dict) -> str:
    cell, pad, top = 34, 46, 56
    n = 11
    panel_w = pad + n * cell + 20
    width = panel_w * len(scopes) + 10
    height = top + n * cell + 90
    vals = [r["mrr_by_scope"].get(s) for r in grid_rows for s in scopes if r["mrr_by_scope"].get(s) is not None]
    lo, hi = min(vals), max(vals)

    def color(v):  # single-hue ramp, light -> dark; text flips for contrast
        t = 0 if hi == lo else (v - lo) / (hi - lo)
        r, g, b = (int(235 - 195 * t), int(244 - 150 * t), int(250 - 110 * t))
        return f"rgb({r},{g},{b})", ("#0b1f33" if t < 0.55 else "#ffffff")

    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" font-family="sans-serif" font-size="10">',
           f'<rect width="{width}" height="{height}" fill="#ffffff"/>',
           f'<text x="10" y="18" font-size="13" font-weight="bold">Convex fusion weight sensitivity, dev videos only (MRR)</text>',
           f'<text x="10" y="34" fill="#444">Cell = weights (vector, keyword); tag weight = 1 - vector - keyword. Outlined cell = best mean MRR over scopes.</text>']
    for p, scope in enumerate(scopes):
        ox = 10 + p * panel_w
        out.append(f'<text x="{ox + pad}" y="{top - 8}" font-weight="bold">scope {scope} ({dev_counts.get(scope, 0)} dev questions)</text>')
        for r in grid_rows:
            v, k = r["weights"]["vector"], r["weights"]["keyword"]
            mrr = r["mrr_by_scope"].get(scope)
            if mrr is None:
                continue
            x = ox + pad + round(v * 10) * cell
            y = top + (10 - round(k * 10)) * cell
            fill, ink = color(mrr)
            is_best = r["weights"] == best["weights"]
            stroke = ' stroke="#d4380d" stroke-width="3"' if is_best else ' stroke="#ffffff" stroke-width="1"'
            out.append(f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" fill="{fill}"{stroke}/>')
            out.append(f'<text x="{x + cell / 2}" y="{y + cell / 2 + 3}" text-anchor="middle" fill="{ink}">{mrr:.2f}</text>')
        for i in range(0, 11, 2):
            out.append(f'<text x="{ox + pad + i * cell + cell / 2}" y="{top + n * cell + 14}" text-anchor="middle" fill="#444">{i / 10:.1f}</text>')
            out.append(f'<text x="{ox + pad - 6}" y="{top + (10 - i) * cell + cell / 2 + 3}" text-anchor="end" fill="#444">{i / 10:.1f}</text>')
        out.append(f'<text x="{ox + pad + n * cell / 2}" y="{top + n * cell + 32}" text-anchor="middle" fill="#222">vector weight</text>')
        out.append(f'<text x="{ox + 8}" y="{top + n * cell / 2}" transform="rotate(-90 {ox + 8} {top + n * cell / 2})" text-anchor="middle" fill="#222">keyword weight</text>')
    bw = best["weights"]
    out.append(f'<text x="10" y="{height - 30}" fill="#222">Best: vector {bw["vector"]:.1f}, keyword {bw["keyword"]:.1f}, tag {bw["tag"]:.1f}; mean dev MRR {best["mrr_mean"]:.3f}. Colour scale {lo:.3f} (light) to {hi:.3f} (dark), shared across panels.</text>')
    out.append(f'<text x="{10}" y="{height - 14}" fill="#444">The tag branch has no scores on this benchmark (its questions carry no tags), so cells off the tag = 0 line differ only by rescaling.</text>')
    out.append("</svg>")
    return "\n".join(out)


def summarise(args, meta, table, comps, temporal) -> str:
    L = ["# Retrieval ablation summary", ""]
    L.append(f"Stage: **{args.stage}** (production = reranker applied to the top {A.RERANK_TOP}; retrieval = no reranker anywhere).")
    L.append(f"Questions: {meta['n_items']} question-scope records from {meta['n_videos_pool']} dev videos "
             f"(dev {len(meta['split']['dev'])} videos for weight tuning, test {len(meta['split']['test'])} videos for reporting). "
             f"Dropped for missing rerank scores: {meta['dropped_for_missing_rerank']}.")
    bw = meta["convex_weights"]
    L.append(f"Convex weights chosen on dev videos only: vector {bw['vector']}, keyword {bw['keyword']}, tag {bw['tag']} "
             f"(mean dev MRR {meta['convex_dev_mrr']:.3f}). All comparisons below are on the test videos.")
    L.append("")
    L.append("## What the pools hold")
    for branch, c in meta["branch_coverage"].items():
        L.append(f"- {branch} branch: returned something in {c['records_with_candidates']} of {c['records']} records, at most {c['max_per_record']} candidates.")
    L.append("")
    L.append("## Which components help (configuration vs full, test videos)")
    L.append("Significant = Holm-adjusted p < 0.05 on the test AND the cluster-bootstrap interval of the difference excludes 0.")
    L.append("")
    by = defaultdict(list)
    for r in comps:
        if r["population"] == "test":
            by[r["config"]].append(r)
    verdicts = {}
    for name in [n for n in A.CONFIGS if n != A.BASELINE]:
        spec = A.CONFIGS[name]
        if spec.get("identical_to"):
            verdicts[name] = ("not testable", "identical to full by construction: production does not serve section-level (hierarchical) retrieval. "
                              "Its effect needs that path switched on (not measured here).")
            continue
        if name in meta["uninformative"]:
            verdicts[name] = ("uninformative", f"{meta['uninformative'][name]}; not tested.")
            continue
        rows = by.get(name, [])
        if not rows:
            verdicts[name] = ("no data", "no rows (missing data)")
            continue
        sig = [r for r in rows if r["significant"]]
        parts = []
        for r in sorted(rows, key=lambda r: (scope_sort(r["scope"]), r["test"])):
            mark = "significant" if r["significant"] else "not significant"
            parts.append(f"{r['scope']} {r['metric']} {r['diff_vs_full']:+.3f} [{r['diff_lo']:+.3f}, {r['diff_hi']:+.3f}] p_holm={r['p_holm']:.3g} ({mark})")
        worse = [r for r in sig if r["direction"] == "worse"]
        better = [r for r in sig if r["direction"] == "better"]
        label = ("full is better (component helps)" if worse and not better else
                 "variant is better than full" if better and not worse else
                 "mixed" if worse and better else "no significant difference")
        verdicts[name] = (label, "; ".join(parts))
    for name, (label, detail) in verdicts.items():
        L.append(f"- **{name}**: {label}. {detail}")
    L.append("")
    helps = [n for n, (lab, _) in verdicts.items() if lab.startswith("full is better")]
    nothelp = [n for n, (lab, _) in verdicts.items() if lab == "no significant difference"]
    L.append(f"Removing these hurts significantly: {', '.join(helps) or 'none'}.")
    L.append(f"No significant difference from full: {', '.join(nothelp) or 'none'}.")
    blind = [n for n, (lab, _) in verdicts.items() if lab in ("uninformative", "not testable")]
    L.append(f"Rows that say nothing on this data: {', '.join(blind) or 'none'}.")
    if meta["uninformative"]:
        L.append("The tuned convex weights mean nothing when the other branches are empty: every weighting gives the same ranking." if "convex_tuned" in meta["uninformative"] else "")
    L.append("")
    L.append("## Caveats")
    for c in meta["caveats"]:
        L.append(f"- {c}")
    return "\n".join(L) + "\n"


CAVEATS = [
    "Gold is the existing rag-diverse-v1 dev split (REVIEWED, verdict answered), not the older 168-question file, which is no longer in the repository. Held-out rows are never read.",
    "Every configuration re-ranks one pool per question and scope: up to 100 candidates per branch (the indexer raises the requested pool to the result limit), not the 200 of the saved benchmark runs; the union is cut to 100 by RRF k=60. Check saved_run_check.md.",
    "The benchmark sends no tags, so the tag branch is empty. The keyword branch requires every word of the query, so full-sentence questions may never match: see 'What the pools hold'.",
    "Production does not serve section-level retrieval, so no_section_summaries equals full by construction. The generated section summary text is not read at answer time at all.",
    "opening and timestamp questions carry no content words; plain retrieval cannot find them (their routing lives outside retrieval). table_content_only.csv drops them.",
    "p-values treat questions as independent; intervals respect video clustering. Few test videos means wide intervals and low power: non-significant does not mean equal.",
    "Models are judged by overlap with a single gold interval, so a correct nearby moment outside the interval counts as a miss. IoU is limited by chunk length.",
]


# ------------------------------------------------------------------ main


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("run_dir", type=Path)
    ap.add_argument("--stage", choices=("production", "retrieval"), default="production")
    ap.add_argument("--dev-share", type=float, default=0.6)
    ap.add_argument("--seed", type=int, default=A.SEED)
    args = ap.parse_args(argv)
    run_dir: Path = args.run_dir
    items, rerank = load_run(run_dir)
    if not items:
        raise SystemExit("no items in run")

    videos = sorted({it["fixtureId"] for it in items})
    split = A.split_videos(videos, seed=args.seed, dev_share=args.dev_share)
    dev_set, test_set = set(split["dev"]), set(split["test"])
    dev_items = [it for it in items if it["fixtureId"] in dev_set]
    test_items = [it for it in items if it["fixtureId"] in test_set]

    grid = A.grid_search_convex(dev_items)
    weights = grid["best"]["weights"]
    configs = configs_for(args.stage, weights)

    need = needed_rerank(items, configs, test_set)
    have = {iid: ids for iid, ids in need.items() if all(i in rerank.get(iid, {}) for i in ids)}
    need_missing = {iid: [i for i in ids if i not in rerank.get(iid, {})] for iid, ids in need.items() if iid not in have}
    (run_dir / "needed_rerank.json").write_text(json.dumps(need_missing, indent=1))

    results, missing = evaluate(items, rerank, configs, test_set)
    drop = set(missing)
    kept = [it for it in items if it["itemId"] not in drop]
    kept_test = [it for it in kept if it["fixtureId"] in test_set]
    names = list(configs)
    non_convex = [n for n in names if configs[n]["kind"] != "convex"]

    uninformative = A.uninformative_configs(items, configs)
    table = table_rows(results, kept_test, names, "test", A.METRICS, uninformative=uninformative)
    table_all = table_rows(results, kept, non_convex, "all-pool-videos", A.METRICS, uninformative=uninformative)
    table_content = table_rows(results, kept_test, names, "test-content-only", A.METRICS, extra_filter=lambda it: it["type"] in CONTENT_TYPES, uninformative=uninformative)
    comps = comparisons(results, kept_test, names, "test", uninformative) + comparisons(results, kept, non_convex, "all-pool-videos", uninformative)
    temporal = temporal_rows(results, kept_test, names, "test")

    write_csv(run_dir / "table.csv", table)
    write_csv(run_dir / "table_all_videos.csv", table_all)
    write_csv(run_dir / "table_content_only.csv", table_content)
    write_csv(run_dir / "comparisons.csv", comps)
    write_csv(run_dir / "temporal.csv", temporal)
    write_csv(run_dir / "convex_grid.csv", [
        {"vector": r["weights"]["vector"], "keyword": r["weights"]["keyword"], "tag": r["weights"]["tag"], "mrr_mean": round(r["mrr_mean"], 4),
         **{f"mrr_{s}": round(v, 4) for s, v in sorted(r["mrr_by_scope"].items(), key=lambda kv: scope_sort(kv[0]))}} for r in grid["rows"]])
    scopes = sorted({it["scope"] for it in dev_items}, key=scope_sort)
    dev_counts = {s: sum(1 for it in dev_items if it["scope"] == s) for s in scopes}
    (run_dir / "convex_sensitivity.svg").write_text(sensitivity_svg(grid["rows"], grid["best"], scopes, dev_counts))
    (run_dir / "split.json").write_text(json.dumps({"seed": args.seed, "dev_share": args.dev_share, **split}, indent=1))

    meta = {
        "stage": args.stage, "n_items": len(items), "n_videos_pool": len(videos), "split": split,
        "convex_weights": weights, "convex_dev_mrr": grid["best"]["mrr_mean"], "dropped_for_missing_rerank": len(drop),
        "uninformative": uninformative, "branch_coverage": A.branch_coverage(items),
        "resamples": RESAMPLES, "bootstrap_seed": S.DEFAULT_SEED, "split_seed": args.seed, "caveats": CAVEATS,
        "configs": {n: {k: v for k, v in c.items() if k != "branches"} for n, c in configs.items()},
    }
    (run_dir / "analysis.json").write_text(json.dumps(meta, indent=1, default=str))
    (run_dir / "summary.md").write_text(summarise(args, meta, table, comps, temporal))
    print(f"{len(items)} items, {len(videos)} videos (dev {len(split['dev'])} / test {len(split['test'])}); "
          f"convex weights {weights}; {len(drop)} items dropped for missing rerank scores; wrote {run_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
