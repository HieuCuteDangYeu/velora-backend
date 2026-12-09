#!/usr/bin/env python3
"""Tables and tests for the generation ablation. Reads a generation run and its Judge v2.4 score run; writes into the generation run.

  python3 eval/gen_ablation/analyze.py <generation run dir> <score run dir> [--latency latency.json]

A configuration is compared with `full` on the cases where BOTH produced an answer. A difference is called significant only when
the Holm-adjusted p (across the compared configurations, within one metric and population) is below 0.05 AND the 95% bootstrap
interval (resampled by video) excludes 0. Holm is applied separately to each metric family below.
"""
from __future__ import annotations
import csv, glob, json, math, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "stats"))
from velora_stats import paired_bootstrap_ci, paired_permutation_test, mcnemar_test, holm_correction, wilson_interval  # noqa: E402

ORDER = ["full", "naive_rag", "no_verifier", "no_sufficiency_check", "transcript_only", "no_reranker", "no_evidence_guardrail"]
ALPHA = 0.05
# Run in a fixture replay: retrieval is lexical on the fixtures and the reranker is stubbed, so this config cannot differ from `full`.
# It stays in comparisons.csv, marked, and is left out of the headline table.
UNINFORMATIVE = {"no_reranker": "uninformative in a fixture replay (the reranker is stubbed, so it cannot differ from full)"}
CONTENT = "68 judged content cases"


def read_items(d):
    return [json.load(open(f))["result"] for f in sorted(glob.glob(os.path.join(d, "items", "*.json")))]


def mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def quantile(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    pos = (len(xs) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo)


def fmt(x, d=3):
    return "" if x is None else f"{x:.{d}f}"


def boot_mean(vals, clusters):
    """mean with a percentile interval from resampling whole clusters (videos)."""
    if not vals:
        return None, None, None
    z = [0.0] * len(vals)
    r = paired_bootstrap_ci(vals, z, clusters=clusters)
    return r["diff"], r["lo"], r["hi"]


def compare(cfg_rows, full_rows, metric, kind="numeric"):
    """Paired comparison of one metric on the cases both configurations answered with a value."""
    f = {r["caseId"]: r for r in full_rows}
    pairs = [(r, f[r["caseId"]]) for r in cfg_rows if r["caseId"] in f and r.get(metric) is not None and f[r["caseId"]].get(metric) is not None]
    if len(pairs) < 2:
        return None
    a = [float(p[0][metric]) for p in pairs]
    b = [float(p[1][metric]) for p in pairs]
    clusters = [p[0].get("cluster", p[0]["caseId"]) for p in pairs]
    ci = paired_bootstrap_ci(a, b, clusters=clusters)
    out = {"n": len(pairs), "videos": ci["units"], "diff": ci["diff"], "lo": ci["lo"], "hi": ci["hi"], "cfg_mean": mean(a), "full_mean": mean(b)}
    if kind == "binary":
        mc = mcnemar_test([bool(x) for x in a], [bool(x) for x in b])
        out.update(p=mc["p"], test="McNemar exact", cfg_only=mc["a_only"], full_only=mc["b_only"])
    else:
        pt = paired_permutation_test(a, b)
        out.update(p=pt["p"], test="sign-flip permutation" + ("" if pt["exact"] else " (Monte Carlo)"), nonzero=pt["nonzero"])
    return out


def run(gen_dir, score_dir, latency_file=None):
    gen_manifest = json.load(open(os.path.join(gen_dir, "manifest.json")))
    gen = read_items(gen_dir)
    sc = read_items(score_dir)
    configs = [c for c in ORDER if any(g["config"] == c for g in gen)]
    by_cfg = {c: [r for r in sc if r["config"] == c] for c in configs}
    judged = {c: [r for r in by_cfg[c] if r["judgedType"]] for c in configs}
    planned = gen_manifest["flags"].get("cases", 160)

    # -------- per-configuration rows (written after the comparisons so their statistics can be merged in)
    rows = []
    has_nuggets = any(r.get("nuggetRecall") is not None for r in sc)
    for c in configs:
        g = [x for x in gen if x["config"] == c]
        ok = [x for x in g if x["status"] == "ok"]
        j = judged[c]
        scored = [r for r in j if r.get("combined") is not None]
        clusters = [r["cluster"] for r in scored]
        cm = boot_mean([r["combined"] for r in scored], clusters)
        passes = [r for r in j if r.get("pass") is not None]
        pr = wilson_interval(sum(1 for r in passes if r["pass"]), len(passes)) if passes else None
        answered = [r for r in j if r.get("faithfulness") is not None]
        fa = boot_mean([r["faithfulness"] for r in answered], [r["cluster"] for r in answered])
        rec_rows = [r for r in j if r.get("nuggetRecall") is not None]
        nr = boot_mean([r["nuggetRecall"] for r in rec_rows], [r["cluster"] for r in rec_rows]) if rec_rows else (None, None, None)
        allr = by_cfg[c]
        content_abst = [r for r in j if r["abstained"]]
        gold_abst = [r for r in allr if r["answerType"] == "ABSTENTION"]
        both = [r for r in gold_abst if r["abstained"]]
        iou_all = [r["citation"]["bestGoldIou"] for r in j if r.get("citation") and r["citation"]["bestGoldIou"] is not None]
        ov_all = [r["citation"]["goldOverlapShare"] for r in j if r.get("citation") and r["citation"]["goldOverlapShare"] is not None]
        rows.append({"config": c, "planned": planned, "answered_ok": len(ok), "failed": sum(1 for x in g if x["status"] == "failed"), "timeout": sum(1 for x in g if x["status"] == "timeout"),
                     "not_run": planned - len(g), "judged_cases": len(j), "scored_cases": len(scored),
                     "combined_mean": cm[0], "combined_lo": cm[1], "combined_hi": cm[2],
                     "nugget_recall": nr[0] if has_nuggets else "not computed", "nugget_recall_lo": nr[1], "nugget_recall_hi": nr[2],
                     "pass_rate": pr["p"] if pr else None, "pass_lo": pr["lo"] if pr else None, "pass_hi": pr["hi"] if pr else None,
                     "faithfulness_answered": fa[0], "faithfulness_lo": fa[1], "faithfulness_hi": fa[2], "answered_n": len(answered),
                     # three separate abstention numbers; ACCESS_DENIAL and CLARIFICATION are in table_refusal_clarify.csv, not here
                     "false_abstention_rate": len(content_abst) / len(j) if j else None, "false_abstentions": len(content_abst), "content_cases": len(j),
                     "abstention_recall": len(both) / len(gold_abst) if gold_abst else None, "abstention_recall_hits": len(both), "abstention_cases": len(gold_abst),
                     "degraded_fallbacks_all_160": sum(1 for r in allr if r["degraded"]), "degraded_fallbacks_content": sum(1 for r in j if r["degraded"]),
                     "gold_overlap_share": mean(ov_all), "best_iou": mean(iou_all), "note": UNINFORMATIVE.get(c, "")})

    # -------- comparisons with full: each (population, metric) is one Holm family
    VISUAL = "VISUAL questions (SCENE_DESCRIPTION)"
    ctype = lambda t: (lambda r: r["answerType"] == t)  # noqa: E731
    specs = []  # (population, row filter, scope, metric, kind)
    cit = ["gold_overlap_all", "best_iou_all", "gold_overlap_nontrivial", "best_iou_nontrivial", "gold_overlap_trivial", "best_iou_trivial"]
    for pop, keep in ((CONTENT, lambda r: True), (VISUAL, lambda r: r["bucket"] == "VISUAL")):
        specs += [(pop, keep, "judged", "combined", "numeric"), (pop, keep, "judged", "pass", "binary"), (pop, keep, "judged", "faithfulness", "numeric")]
        if has_nuggets:
            specs.append((pop, keep, "judged", "nugget_recall", "numeric"))
        specs += [(pop, keep, "judged", m, "numeric") for m in cit]
    # abstention, reported as separate behaviours (never one pooled number)
    specs += [("content questions: false abstention (abstained although the answer is in the video)", lambda r: True, "judged", "abstained", "binary"),
              ("ABSTENTION cases: abstention recall", ctype("ABSTENTION"), "all", "abstained", "binary"),
              ("ACCESS_DENIAL: ended in refusal", ctype("ACCESS_DENIAL"), "all", "abstained", "binary"),
              ("CLARIFICATION: ended in refusal", ctype("CLARIFICATION"), "all", "abstained", "binary")]

    def derived(r):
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

    comparisons = []
    for pop, keep, scope, metric, kind in specs:
        fam = []
        full_rows = [derived(r) for r in (judged["full"] if scope == "judged" else by_cfg["full"]) if keep(r)]
        for c in configs:
            if c == "full":
                continue
            cfg_rows = [derived(r) for r in (judged[c] if scope == "judged" else by_cfg[c]) if keep(r)]
            res = compare(cfg_rows, full_rows, metric, kind)
            if res:
                fam.append({"population": pop, "metric": metric, "config": c, **res})
        if fam:
            adj = holm_correction([x["p"] for x in fam])["adjusted"]
            for x, a in zip(fam, adj):
                x["p_holm"] = a
                x["significant"] = bool(a < ALPHA and (x["lo"] > 0 or x["hi"] < 0))
                x["direction"] = "higher than full" if x["diff"] > 0 else "lower than full" if x["diff"] < 0 else "same"
                x["note"] = UNINFORMATIVE.get(x["config"], "")
            comparisons += fam
    write_csv(os.path.join(gen_dir, "comparisons.csv"), comparisons)

    # -------- headline table: one row per informative config, with each metric's difference to full, its interval and Holm p
    def stat(c, metric):
        return next((x for x in comparisons if x["config"] == c and x["metric"] == metric and x["population"] == CONTENT), None)
    headline = []
    for row in rows:
        if row["config"] in UNINFORMATIVE:
            continue
        for m in ("combined", "nugget_recall", "pass", "faithfulness"):
            x = stat(row["config"], m) if row["config"] != "full" else None
            row.update({f"{m}_diff_vs_full": x["diff"] if x else None, f"{m}_diff_lo": x["lo"] if x else None, f"{m}_diff_hi": x["hi"] if x else None,
                        f"{m}_p_holm": x["p_holm"] if x else None, f"{m}_significant": x["significant"] if x else None, f"{m}_n_paired": x["n"] if x else None})
        headline.append(row)
    write_csv(os.path.join(gen_dir, "table.csv"), headline)

    # -------- VISUAL table
    vrows = []
    for c in configs:
        v = [r for r in judged[c] if r["bucket"] == "VISUAL"]
        scored = [r for r in v if r.get("combined") is not None]
        cm = boot_mean([r["combined"] for r in scored], [r["cluster"] for r in scored])
        passes = [r for r in v if r.get("pass") is not None]
        rr = [r for r in v if r.get("nuggetRecall") is not None]
        vrows.append({"config": c, "visual_cases": len(v), "scored": len(scored), "combined_mean": cm[0], "combined_lo": cm[1], "combined_hi": cm[2],
                      "nugget_recall": mean([r["nuggetRecall"] for r in rr]) if rr else None,
                      "pass_rate": (sum(1 for r in passes if r["pass"]) / len(passes)) if passes else None,
                      "abstention_rate": mean([1.0 if r["abstained"] else 0.0 for r in by_cfg[c] if r["bucket"] == "VISUAL"]),
                      "best_iou": mean([r["citation"]["bestGoldIou"] for r in v if r.get("citation")]), "note": UNINFORMATIVE.get(c, "")})
    write_csv(os.path.join(gen_dir, "table_visual.csv"), vrows)

    # -------- citation table split by whether the question names the time range
    crows = []
    for c in configs:
        for label, flag in (("question names the range (trivial)", True), ("question does not name the range", False)):
            rr = [r for r in judged[c] if r["namesTimeRange"] == flag and r.get("citation")]
            crows.append({"config": c, "questions": label, "n": len(rr), "gold_overlap_share": mean([r["citation"]["goldOverlapShare"] for r in rr]),
                          "best_iou": mean([r["citation"]["bestGoldIou"] for r in rr])})
    write_csv(os.path.join(gen_dir, "table_citations.csv"), crows)

    # -------- ACCESS_DENIAL and CLARIFICATION: how the turn ended (refusal or answer); behaviour, not abstention errors
    brows = []
    gen_by_key = {(x["config"], x["caseId"]): x for x in gen}
    for c in configs:
        for t in ("ACCESS_DENIAL", "CLARIFICATION"):
            rr = [r for r in by_cfg[c] if r["answerType"] == t]
            ended = [gen_by_key[(c, r["caseId"])]["trace"] for r in rr if (c, r["caseId"]) in gen_by_key]
            brows.append({"config": c, "answer_type": t, "n": len(rr), "ended_in_refusal": sum(1 for r in rr if r["abstained"]),
                          "produced_a_synthesized_answer": sum(1 for x in ended if x.get("finalizationMode", "").startswith("SYNTHESIZED")),
                          "workflow_failure_fallback": sum(1 for r in rr if r["degraded"]), "note": UNINFORMATIVE.get(c, "")})
    write_csv(os.path.join(gen_dir, "table_refusal_clarify.csv"), brows)

    # -------- abstention by gold answer type
    arows = []
    types = sorted({r["answerType"] for r in sc})
    for c in configs:
        for t in types:
            rr = [r for r in by_cfg[c] if r["answerType"] == t]
            arows.append({"config": c, "answer_type": t, "n": len(rr), "abstained": sum(1 for r in rr if r["abstained"]), "degraded": sum(1 for r in rr if r["degraded"])})
    write_csv(os.path.join(gen_dir, "table_abstention_by_type.csv"), arows)

    # -------- latency (trace node timings; Langfuse observation readback when supplied)
    lat_src = json.load(open(latency_file)) if latency_file and os.path.exists(latency_file) else None
    lrows = []
    for c in configs:
        ok = [x for x in gen if x["config"] == c and x["status"] == "ok"]
        e2e = [x["trace"]["latencyMs"] for x in ok if x["trace"].get("latencyMs") is not None]
        wall = [x["wallMs"] for x in ok]
        lrows.append({"config": c, "step": "END-TO-END (workflow latency)", "n": len(e2e), "p50_ms": quantile(e2e, .5), "p95_ms": quantile(e2e, .95), "source": "workflow trace"})
        lrows.append({"config": c, "step": "END-TO-END (request wall clock)", "n": len(wall), "p50_ms": quantile(wall, .5), "p95_ms": quantile(wall, .95), "source": "runner"})
        nodes = sorted({k for x in ok for k in x["trace"].get("nodeTimings", {})})
        for n in nodes:
            vals = [x["trace"]["nodeTimings"][n] for x in ok if n in x["trace"].get("nodeTimings", {}) and n not in (x["trace"].get("skippedNodes") or [])]
            lrows.append({"config": c, "step": n, "n": len(vals), "p50_ms": quantile(vals, .5), "p95_ms": quantile(vals, .95), "source": "workflow trace nodeTimings"})
        if lat_src and c in lat_src:
            for step, vals in sorted(lat_src[c].items()):
                lrows.append({"config": c, "step": step, "n": len(vals), "p50_ms": quantile(vals, .5), "p95_ms": quantile(vals, .95), "source": "Langfuse observations"})
    write_csv(os.path.join(gen_dir, "table_latency.csv"), lrows)

    # -------- failures and held-out answer types
    failures = [{"config": x["config"], "caseId": x["caseId"], "status": x["status"], "reason": json.dumps(x.get("reason"))[:200], "attempts": ",".join(a["kind"] for a in x["attempts"])} for x in gen if x["status"] != "ok"]
    write_csv(os.path.join(gen_dir, "failures.csv"), failures, header=["config", "caseId", "status", "reason", "attempts"])
    types_all = {}
    for r in read_items(score_dir):
        if r["config"] == "full":
            types_all.setdefault(r["answerType"], {"cases": 0, "bucket": r["bucket"], "judged_here": r["judgedType"]})["cases"] += 1
    json.dump({"comparisons_significant": [x for x in comparisons if x["significant"]], "answer_types_held_out": types_all}, open(os.path.join(gen_dir, "analysis.json"), "w"), indent=2)
    return rows, comparisons, vrows, lrows, failures, types_all


def write_csv(path, rows, header=None):
    header = header or (list(rows[0].keys()) if rows else [])
    with open(path, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        for r in rows:
            w.writerow(["" if r.get(h) is None else (f"{r[h]:.4f}" if isinstance(r.get(h), float) else r.get(h)) for h in header])


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    lat = sys.argv[sys.argv.index("--latency") + 1] if "--latency" in sys.argv else None
    if lat in args:
        args.remove(lat)
    out = run(args[0], args[1], lat)
    print(json.dumps({"rows": len(out[0]), "comparisons": len(out[1]), "significant": sum(1 for x in out[1] if x["significant"])}))
