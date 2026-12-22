#!/usr/bin/env python3
"""Goal 13B step 3: the generation ablation (fixture replay, Judge v2.4) on the Goal 13A answer cases, T3 tables.

    extract  --scores D1 D2 D3 --gens G1 G2 G3 --out RUN [--sets FILE] [--old-scores DIR --old-gen DIR]
                                    score folders and generation folders of the three replays -> text-free records.jsonl.gz
    analyze  RUN [--check]          every table from the saved records only (one command, no network, no held-out text)
    manifest RUN                    manifest.json that passes eval/lib/check-run.cjs

Design (PREREG T3, DEVIATIONS 2026-12-21): configurations full, naive_rag, transcript_only, no_sufficiency_check, no_verifier. New cases: three replays of the
same frozen fixtures; the per-case value of a metric is the mean over the replays. Old cases (the 68 judged and 24 abstention cases of Goal 4b): the one 4b run.
Populations: primary = old 68 + the 174 new content cases; new-only = the 174; sensitivity 1 = the 101 unflagged; sensitivity 2 = the 156 without the 18
no-speech flagged cases (both sensitivity sets are subsets of the 174 and carry no old cases). The 60 unanswerable new cases are in no content set; they give the
decline rate (and, with the 24 old ABSTENTION cases, a pooled rate). Statistics: video-level percentile bootstrap (2,000 resamples, seed 20261218), sign-flip test
over whole videos (10,000 flips), Holm over the four comparisons with full within one (population, metric). Significant = Holm p < 0.05 and the interval excludes 0.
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
import common13b as C  # noqa: E402

S, X = C.S, C.X
PREREG_SEED = 20261218
BOOT = 2_000
FLIPS = 10_000
CONFIGS = ["full", "naive_rag", "transcript_only", "no_sufficiency_check", "no_verifier"]
ABSTENTION_TYPE = "ABSTENTION"
KEEP = ["config", "caseId", "answerType", "bucket", "cluster", "abstained", "degraded", "judgedType", "namesTimeRange", "faithfulness", "nuggetRecall", "vitalRecall", "combined", "pass", "scoredAs"]
NUMERIC = ["combined", "nuggetRecall", "faithfulness", "pass", "abstained", "bestGoldIou", "goldOverlapShare"]
POPULATIONS = [("primary", "primary: old 68 + all 174 new content cases"), ("new_only", "new only: the 174 content cases"),
               ("sens1", "sensitivity 1: the 101 cases the owner did not flag"), ("sens2", "sensitivity 2: the 156 without the 18 no-speech cases")]


# ------------------------------------------------------------------------------------------------------------------------------ extract
def read_items(d: Path) -> list[dict]:
    return [json.loads(f.read_text())["result"] for f in sorted((d / "items").glob("*.json"))]


def cmd_extract(scores: list[Path], gens: list[Path], out: Path, sets_file: Path, old_scores: Path, old_gen: Path) -> None:
    sets = json.loads(sets_file.read_text())["sets"]
    member = defaultdict(list)
    for name, ids in sets.items():
        for i in ids:
            member[i].append(name)
    out.mkdir(parents=True, exist_ok=True)
    recs, lat, fails = [], [], []
    for r, (sd, gd) in enumerate(zip(scores, gens), 1):
        gen = {(g["config"], g["caseId"]): g for g in read_items(gd)}
        for g in gen.values():
            if g["status"] != "ok":
                fails.append({"cohort": "new", "replay": r, "config": g["config"], "caseId": g["caseId"], "status": g["status"]})
        for s in read_items(sd):
            if s["config"] not in CONFIGS:
                continue
            row = {k: s.get(k) for k in KEEP}
            c = s.get("citation") or {}
            row.update(cohort="new", replay=r, bestGoldIou=c.get("bestGoldIou"), goldOverlapShare=c.get("goldOverlapShare"), sets=member.get(s["caseId"], []))
            recs.append(row)
            g = gen.get((s["config"], s["caseId"]))
            if g and g["status"] == "ok":
                lat.append({"replay": r, "config": s["config"], "caseId": s["caseId"], "latencyMs": g["trace"].get("latencyMs"), "nodeTimings": g["trace"].get("nodeTimings") or {}, "skipped": g["trace"].get("skippedNodes") or [],
                            "verifierPassed": g["trace"].get("verifierPassed"), "answerType": s["answerType"]})
    for s in read_items(old_scores):
        if s["config"] not in CONFIGS:
            continue
        row = {k: s.get(k) for k in KEEP}
        c = s.get("citation") or {}
        row.update(cohort="old", replay=1, bestGoldIou=c.get("bestGoldIou"), goldOverlapShare=c.get("goldOverlapShare"), sets=[])
        recs.append(row)
    for g in read_items(old_gen):
        if g["config"] in CONFIGS and g["status"] != "ok":
            fails.append({"cohort": "old", "replay": 1, "config": g["config"], "caseId": g["caseId"], "status": g["status"]})
    gz_write(out / "records.jsonl.gz", recs)
    gz_write(out / "latency.jsonl.gz", lat)
    write_csv(out / "failures.csv", fails or [{"cohort": "", "replay": "", "config": "", "caseId": "", "status": "none"}])
    print(f"{len(recs)} records ({sum(1 for r in recs if r['cohort'] == 'new')} new), {len(lat)} latency rows, {len(fails)} failed or timed-out generation items")


def gz_write(path: Path, rows) -> None:
    import io
    raw = io.BytesIO()
    with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as g:
        for r in rows:
            g.write((json.dumps(r, sort_keys=True) + "\n").encode())
    path.write_bytes(raw.getvalue())


def gz_read(path: Path) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf8") as fh:
        return [json.loads(line) for line in fh]


def write_csv(path: Path, rows: list[dict]) -> None:
    cols = list(dict.fromkeys(k for r in rows for k in r))  # union, first-appearance order (a row may carry extra columns)
    with open(path, "w", newline="", encoding="utf8") as fh:
        w = csv.writer(fh)
        w.writerow(cols)
        for r in rows:
            w.writerow(["" if r.get(c) is None else (f"{r[c]:.4f}" if isinstance(r.get(c), float) else r[c]) for c in cols])


# ------------------------------------------------------------------------------------------------------------------------------ aggregate
def aggregate(recs: list[dict]) -> list[dict]:
    """One row per (config, case): metrics averaged over the replays that have a value (a case has up to three replays)."""
    by = defaultdict(list)
    for r in recs:
        by[(r["config"], r["caseId"])].append(r)
    out = []
    for (cfg, cid), rs in by.items():
        a = dict(rs[0])
        a["replays"] = len(rs)
        a["abstained"] = statistics.fmean(1.0 if r["abstained"] else 0.0 for r in rs)
        a["pass"] = _mean([None if r["pass"] is None else (1.0 if r["pass"] else 0.0) for r in rs])
        for k in ("combined", "nuggetRecall", "faithfulness", "bestGoldIou", "goldOverlapShare"):
            a[k] = _mean([r[k] for r in rs])
        out.append(a)
    return out


def _mean(xs):
    xs = [x for x in xs if x is not None]
    return statistics.fmean(xs) if xs else None


def boot_mean(values, clusters):
    if not values:
        return None, None, None
    r = S.paired_bootstrap_ci(values, [0.0] * len(values), resamples=BOOT, seed=PREREG_SEED, clusters=clusters)
    return r["diff"], r["lo"], r["hi"]


def population_rows(agg: list[dict], pop: str) -> tuple[list[dict], list[dict]]:
    """(content rows, abstention rows) of a population."""
    new_in = lambda s: [a for a in agg if a["judgedType"] and a["cohort"] == "new" and s in a["sets"]]  # noqa: E731
    if pop == "primary":
        content = [a for a in agg if a["judgedType"] and a["cohort"] == "old"] + new_in("primary")
    elif pop == "new_only":
        content = new_in("primary")
    elif pop == "sens1":
        content = new_in("sensitivity1_unflagged")
    else:
        content = new_in("sensitivity2_without_no_speech_flagged")
    absn = [a for a in agg if a["answerType"] == ABSTENTION_TYPE and (a["cohort"] == "new" or pop == "primary")]
    return content, absn


# ------------------------------------------------------------------------------------------------------------------------------ tables
def table_rows(agg) -> list[dict]:
    rows = []
    for pop, label in POPULATIONS:
        content, absn = population_rows(agg, pop)
        for cfg in CONFIGS:
            c = [a for a in content if a["config"] == cfg]
            ab = [a for a in absn if a["config"] == cfg]
            row = {"population": pop, "config": cfg, "cases": len({a["caseId"] for a in c}), "videos": len({a["cluster"] for a in c})}
            for key, field in (("combined", "combined"), ("nugget_recall", "nuggetRecall"), ("faithfulness_answered", "faithfulness"), ("pass_rate", "pass"), ("false_abstention", "abstained"), ("best_iou", "bestGoldIou")):
                vals = [(a[field], a["cluster"]) for a in c if a[field] is not None]
                m, lo, hi = boot_mean([v for v, _ in vals], [k for _, k in vals])
                row.update({key: m, key + "_lo": lo, key + "_hi": hi, key + "_n": len(vals)})
            vals = [(a["abstained"], a["cluster"]) for a in ab]
            m, lo, hi = boot_mean([v for v, _ in vals], [k for _, k in vals])
            ks = sum(a["abstained"] for a in ab)
            w = S.wilson_interval(round(ks), len(ab)) if ab else {"lo": None, "hi": None}
            row.update({"decline_rate": m, "decline_lo": lo, "decline_hi": hi, "decline_cases": len(ab), "decline_videos": len({a["cluster"] for a in ab}), "decline_wilson_lo": w["lo"], "decline_wilson_hi": w["hi"]})
            rows.append(row)
    return rows


def comparison_rows(agg) -> list[dict]:
    rows = []
    metrics = [("combined", "combined"), ("nugget_recall", "nuggetRecall"), ("faithfulness", "faithfulness"), ("pass", "pass"), ("false_abstention", "abstained"), ("best_iou", "bestGoldIou")]
    for pop, _ in POPULATIONS:
        content, absn = population_rows(agg, pop)
        families = [(name, field, content) for name, field in metrics] + [("decline", "abstained", absn)]
        for name, field, rowsrc in families:
            full = {a["caseId"]: a for a in rowsrc if a["config"] == "full"}
            fam = []
            for cfg in CONFIGS[1:]:
                pairs = [(a, full[a["caseId"]]) for a in rowsrc if a["config"] == cfg and a["caseId"] in full and a[field] is not None and full[a["caseId"]][field] is not None]
                if len(pairs) < 2:
                    continue
                x = [p[0][field] for p in pairs]
                y = [p[1][field] for p in pairs]
                cl = [p[0]["cluster"] for p in pairs]
                ci = S.paired_bootstrap_ci(x, y, resamples=BOOT, seed=PREREG_SEED, clusters=cl)
                flip = X.cluster_sign_flip_test([a - b for a, b in zip(x, y)], cl, resamples=FLIPS, seed=PREREG_SEED, weights="observations")
                per = X.per_cluster_direction(x, y, cl, min_n=1)
                fam.append({"population": pop, "metric": name, "config": cfg, "n_cases": len(pairs), "n_videos": ci["units"], "config_mean": statistics.fmean(x), "full_mean": statistics.fmean(y),
                            "diff_vs_full": ci["diff"], "ci_lo": ci["lo"], "ci_hi": ci["hi"], "p": flip["p"], "p_exact": flip["exact"], "videos_config_better": per["better"], "videos_config_worse": per["worse"], "videos_tied": per["tied"]})
            if fam:
                adj = S.holm_correction([f["p"] for f in fam])["adjusted"]
                for f, h in zip(fam, adj):
                    f["p_holm"] = h
                    f["significant"] = bool(h < 0.05 and (f["ci_lo"] > 0 or f["ci_hi"] < 0))
                    f["direction"] = "higher than full" if f["diff_vs_full"] > 0 else "lower than full" if f["diff_vs_full"] < 0 else "same"
                rows += fam
    return rows


def replay_rows(recs) -> list[dict]:
    """Per replay (new 174 content cases): the combined score of each configuration and its difference from full; the verifier question replay by replay."""
    rows = []
    new = [r for r in recs if r["cohort"] == "new" and r["judgedType"] and "primary" in r["sets"]]
    for rep in (1, 2, 3):
        mine = [r for r in new if r["replay"] == rep]
        full = {r["caseId"]: r for r in mine if r["config"] == "full"}
        for cfg in CONFIGS:
            cr = [r for r in mine if r["config"] == cfg]
            vals = [(r["combined"], r["cluster"]) for r in cr if r["combined"] is not None]
            m, lo, hi = boot_mean([v for v, _ in vals], [k for _, k in vals])
            row = {"replay": rep, "config": cfg, "cases": len(vals), "combined": m, "combined_lo": lo, "combined_hi": hi}
            if cfg != "full":
                pairs = [(r["combined"], full[r["caseId"]]["combined"], r["cluster"]) for r in cr if r["caseId"] in full and r["combined"] is not None and full[r["caseId"]]["combined"] is not None]
                if len(pairs) >= 2:
                    ci = S.paired_bootstrap_ci([p[0] for p in pairs], [p[1] for p in pairs], resamples=BOOT, seed=PREREG_SEED, clusters=[p[2] for p in pairs])
                    row.update(diff_vs_full=ci["diff"], diff_lo=ci["lo"], diff_hi=ci["hi"], diff_excludes_zero=bool(ci["lo"] > 0 or ci["hi"] < 0))
            rows.append(row)
    return rows


def old_vs_new_rows(agg) -> list[dict]:
    rows = []
    for cfg in CONFIGS:
        for name, field in (("combined", "combined"), ("faithfulness", "faithfulness"), ("nugget_recall", "nuggetRecall")):
            g = {}
            for coh in ("old", "new"):
                sub = [a for a in agg if a["config"] == cfg and a["judgedType"] and a[field] is not None and (a["cohort"] == "old" if coh == "old" else (a["cohort"] == "new" and "primary" in a["sets"]))]
                g[coh] = list(X.cluster_means([a[field] for a in sub], [a["cluster"] for a in sub]).values())
            if len(g["old"]) < 2 or len(g["new"]) < 2:
                continue
            obs = statistics.fmean(g["new"]) - statistics.fmean(g["old"])
            rng = random.Random(PREREG_SEED)
            pool = g["new"] + g["old"]
            hits = 0
            for _ in range(FLIPS):
                rng.shuffle(pool)
                if abs(statistics.fmean(pool[:len(g["new"])]) - statistics.fmean(pool[len(g["new"]):])) >= abs(obs) - 1e-12:
                    hits += 1
            rows.append({"config": cfg, "metric": name, "new_videos": len(g["new"]), "old_videos": len(g["old"]), "new_mean": statistics.fmean(g["new"]), "old_mean": statistics.fmean(g["old"]), "diff_new_minus_old": obs, "p_permutation": (1 + hits) / (1 + FLIPS)})
    return rows


def latency_rows(lat) -> list[dict]:
    rows = []
    def q(xs, p):
        xs = sorted(x for x in xs if x is not None)
        if not xs:
            return None
        pos = (len(xs) - 1) * p
        lo, hi = math.floor(pos), math.ceil(pos)
        return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo)
    for cfg in CONFIGS:
        mine = [l for l in lat if l["config"] == cfg]
        rows.append({"config": cfg, "step": "END-TO-END (workflow latency)", "n": len(mine), "p50_ms": q([l["latencyMs"] for l in mine], 0.5), "p90_ms": q([l["latencyMs"] for l in mine], 0.9)})
        steps = sorted({k for l in mine for k in l["nodeTimings"]})
        for s in steps:
            v = [l["nodeTimings"][s] for l in mine if s in l["nodeTimings"] and s not in l["skipped"]]
            rows.append({"config": cfg, "step": s, "n": len(v), "p50_ms": q(v, 0.5), "p90_ms": q(v, 0.9)})
    return rows


def verifier_rows(lat, recs) -> list[dict]:
    """How often the verifier changed the outcome: full-configuration answers where the verifier did not pass the draft."""
    rows = []
    for at in sorted({l["answerType"] for l in lat}):
        mine = [l for l in lat if l["config"] == "full" and l["answerType"] == at and l["verifierPassed"] is not None]
        if mine:
            rows.append({"answer_type": at, "full_answers_with_verifier_result": len(mine), "verifier_not_passed": sum(1 for l in mine if not l["verifierPassed"]),
                         "share_not_passed": sum(1 for l in mine if not l["verifierPassed"]) / len(mine)})
    return rows


def run_all(run: Path) -> dict[str, list[dict]]:
    recs = gz_read(run / "records.jsonl.gz")
    lat = gz_read(run / "latency.jsonl.gz")
    agg = aggregate(recs)
    return {"table.csv": table_rows(agg), "comparisons.csv": comparison_rows(agg), "replays.csv": replay_rows(recs), "old_vs_new.csv": old_vs_new_rows(agg),
            "latency.csv": latency_rows(lat), "verifier_outcomes.csv": verifier_rows(lat, recs)}


def cmd_analyze(run: Path, check: bool) -> None:
    out = run_all(run)
    for fname, rows in out.items():
        tmp = run / (f".check_{fname}" if check else fname)
        write_csv(tmp, rows)
        if check:
            same = tmp.read_bytes() == (run / fname).read_bytes()
            tmp.unlink()
            if not same:
                raise SystemExit(f"analysis differs from saved: {fname}")
    cmp_ = out["comparisons.csv"]
    summary = {"rows": {k: len(v) for k, v in out.items()}, "significant": [f"{r['population']} {r['metric']} {r['config']} {r['diff_vs_full']:+.3f}" for r in cmp_ if r["significant"]]}
    if not check:
        (run / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    print("generation analysis reproduces the saved files" if check else json.dumps(summary["rows"]))


# ------------------------------------------------------------------------------------------------------------------------------ T12 rows (answer models)
FULL_RUN_GLOB = "eval/results/generation-v3/*-analysis"
ARM_LABEL = {"scout": "Llama 4 Scout 17B-16E (hosted)", "gemma_e2b": "Gemma 4 E2B (local, hosted routing off)"}


def cmd_answers_extract(arms: list[str], out: Path) -> None:
    """--arms scout=GENDIR:SCOREDIR gemma_e2b=GENDIR:SCOREDIR -> answer_records.jsonl.gz (ids, scores, timings, token counts; no text)."""
    recs = []
    for spec in arms:
        name, dirs = spec.split("=")
        gd, sd = (Path(x) for x in dirs.split(":"))
        gen = {(g["config"], g["caseId"]): g for g in read_items(gd)}
        for s in read_items(sd):
            g = gen.get((s["config"], s["caseId"]))
            hc = (g or {}).get("hostedCalls") or []
            row = {k: s.get(k) for k in KEEP}
            c = s.get("citation") or {}
            row.update(arm=name, bestGoldIou=c.get("bestGoldIou"), wallMs=(g or {}).get("wallMs"), latencyMs=((g or {}).get("trace") or {}).get("latencyMs"),
                       fallbacks=len((g or {}).get("hostedFallbacks") or []), promptTokens=sum(h.get("promptTokens") or 0 for h in hc), completionTokens=sum(h.get("completionTokens") or 0 for h in hc),
                       neurons=sum(h.get("neurons") or 0 for h in hc), hostedCalls=len(hc), status=(g or {}).get("status"))
            recs.append(row)
    out.mkdir(parents=True, exist_ok=True)
    gz_write(out / "answer_records.jsonl.gz", recs)
    print(f"{len(recs)} answer-model records")


def cmd_answers_analyze(run: Path, check: bool) -> None:
    full_dirs = sorted(C.REPO.glob(FULL_RUN_GLOB))
    full_recs = [r for r in gz_read(full_dirs[-1] / "records.jsonl.gz") if r["cohort"] == "new" and r["config"] == "full"]
    full = {a["caseId"]: a for a in aggregate(full_recs)}
    recs = gz_read(run / "answer_records.jsonl.gz")
    def metric_rows(arm_rows, content_only=True):
        return [r for r in arm_rows if r["judgedType"]] if content_only else arm_rows
    table, contrasts = [], []
    arms = sorted({r["arm"] for r in recs}, key=lambda a: list(ARM_LABEL).index(a))
    def stats(rows_, getter, cl):
        vals = [(getter(r), r["cluster"]) for r in rows_ if getter(r) is not None]
        return boot_mean([v for v, _ in vals], [k for _, k in vals]) + (len(vals),)
    # reference arm: the production model, three replays averaged per case
    for name, rows_ in [("llama33_70b (production, mean of 3 replays)", [a for a in full.values()])] + [(a, [r for r in recs if r["arm"] == a]) for a in arms]:
        content = [r for r in rows_ if r["judgedType"]]
        absn = [r for r in rows_ if r["answerType"] == ABSTENTION_TYPE]
        g = (lambda f: (lambda r: r[f]))
        row = {"arm": name, "content_cases": len(content), "abstention_cases": len(absn)}
        for key, field in (("combined", "combined"), ("nugget_recall", "nuggetRecall"), ("faithfulness_answered", "faithfulness"), ("false_abstention", "abstained")):
            m, lo, hi, n = stats(content, g(field), None)
            row.update({key: m, key + "_lo": lo, key + "_hi": hi})
        row["decline_rate"] = statistics.fmean(1.0 if (r["abstained"] is True or (isinstance(r["abstained"], float) and r["abstained"] >= 0.5)) else 0.0 for r in absn) if absn else None
        if name in arms:
            ar = [r for r in rows_]
            lat = sorted(r["latencyMs"] for r in ar if r.get("latencyMs") is not None)
            row.update({"latency_p50_ms": lat[len(lat) // 2] if lat else None, "latency_p90_ms": lat[int(0.9 * (len(lat) - 1))] if lat else None, "hosted_fallbacks": sum(r["fallbacks"] for r in ar),
                        "prompt_tokens_per_1000_answers": 1000 * sum(r["promptTokens"] for r in ar) / len(ar), "completion_tokens_per_1000_answers": 1000 * sum(r["completionTokens"] for r in ar) / len(ar),
                        "neurons_per_1000_answers": 1000 * sum(r["neurons"] for r in ar) / len(ar)})
        table.append(row)
    fams = {}
    for arm in arms:
        content = {r["caseId"]: r for r in recs if r["arm"] == arm and r["judgedType"]}
        for metric, field in (("combined", "combined"), ("nugget_recall", "nuggetRecall"), ("faithfulness", "faithfulness"), ("false_abstention", "abstained")):
            pairs = [(content[k], full[k]) for k in content if k in full and content[k][field] is not None and full[k][field] is not None]
            if len(pairs) < 2:
                continue
            x = [float(p[0][field]) for p in pairs]
            y = [float(p[1][field]) for p in pairs]
            cl = [p[0]["cluster"] for p in pairs]
            ci = S.paired_bootstrap_ci(x, y, resamples=BOOT, seed=PREREG_SEED, clusters=cl)
            flip = X.cluster_sign_flip_test([a - b for a, b in zip(x, y)], cl, resamples=FLIPS, seed=PREREG_SEED, weights="observations")
            fams.setdefault(metric, []).append({"arm": arm, "metric": metric, "n_cases": len(pairs), "n_videos": ci["units"], "arm_mean": statistics.fmean(x), "reference_mean": statistics.fmean(y), "diff_vs_70b": ci["diff"], "ci_lo": ci["lo"], "ci_hi": ci["hi"], "p": flip["p"]})
    for metric, fam in fams.items():
        adj = S.holm_correction([f["p"] for f in fam])["adjusted"]
        for f, h in zip(fam, adj):
            f["p_holm"] = h
            f["significant"] = bool(h < 0.05 and (f["ci_lo"] > 0 or f["ci_hi"] < 0))
            contrasts.append(f)
    for fname, rows_ in (("answer_table.csv", table), ("answer_contrasts.csv", contrasts)):
        tmp = run / (f".check_{fname}" if check else fname)
        write_csv(tmp, rows_)
        if check:
            same = tmp.read_bytes() == (run / fname).read_bytes()
            tmp.unlink()
            if not same:
                raise SystemExit(f"analysis differs from saved: {fname}")
    print("answer-model analysis reproduces the saved files" if check else f"{len(table)} arms, {len(contrasts)} contrasts")


def cmd_manifest(run: Path, scores: list[Path], gens: list[Path], started: str, archive: dict) -> None:
    run = run.resolve()
    outputs = sorted(f.name for f in run.iterdir() if f.is_file() and f.name != "manifest.json")
    gm = json.loads((gens[0] / "manifest.json").read_text())
    sm = json.loads((scores[0] / "manifest.json").read_text())
    counts = {"records": len(gz_read(run / "records.jsonl.gz")), "replays": len(scores)}
    C.write_manifest(
        run, goal="generation-v3 (Goal 13B step 3: fixture replay and Judge v2.4 on the Goal 13A answer cases, T3 tables)", command=f"python3 -B eval/stats-13b/generation13b.py analyze {run.relative_to(C.REPO)}", started=started,
        flags={"configs": CONFIGS, "replays": len(scores), "oldRun": "eval/results/gen_ablation/20261209T163918Z (Goal 4b, one replay, reused)", "populations": [p for p, _ in POPULATIONS], "bootstrap": {"resamples": BOOT, "seed": PREREG_SEED}, "signFlips": FLIPS,
               "judge": "Judge v2.4, claude-haiku-4-5-20251001, temperature 0, frozen nuggets heldout-v3 (tag paper-freeze-v3-nuggets-20261221)", "generationFlags": gm["flags"].get("configs"), "productionChange": "none: fixture replay on a laptop worker, hosted ANSWER model"},
        models={**gm.get("models", {}), "judge": sm.get("models", {}).get("judge")},
        dataset_files=[run / "records.jsonl.gz", run / "latency.jsonl.gz"],
        inputs={"generation_runs": [p.name for p in gens], "score_runs": [p.name for p in scores], "private_archive": archive, "note": "answers and per-item folders are archived outside git; records.jsonl.gz holds scores only"},
        outputs=outputs, counts=counts)


def cmd_answers_manifest(run: Path, scores: list[Path], gens: list[Path], started: str, archive: dict) -> None:
    run = run.resolve()
    outputs = sorted(f.name for f in run.iterdir() if f.is_file() and f.name != "manifest.json")
    gm = json.loads((gens[0] / "manifest.json").read_text())
    sm = json.loads((scores[0] / "manifest.json").read_text())
    C.write_manifest(
        run, goal="models-v3-answers (Goal 13B step 3 optional: T12 answer-model rows, configuration full only, 234 new answer cases)", command=f"python3 -B eval/stats-13b/generation13b.py answers-analyze {run.relative_to(C.REPO)}", started=started,
        flags={"configs": ["full"], "arms": {"scout": "AI_CLOUDFLARE_LLM_MODEL=@cf/meta/llama-4-scout-17b-16e-instruct", "gemma_e2b": "AI_CLOUDFLARE_LLM_ENABLED=false (ANSWER on laptop Ollama gemma4 e2b)"},
               "reference": "production Llama 3.3 70B = mean of the three full replays in generation-v3", "replays": 1, "bootstrap": {"resamples": BOOT, "seed": PREREG_SEED}, "signFlips": FLIPS,
               "judge": "Judge v2.4, claude-haiku-4-5-20251001, temperature 0, frozen nuggets heldout-v3", "productionChange": "none: per-request/env override on a fixture replay"},
        models={**gm.get("models", {}), "judge": sm.get("models", {}).get("judge")},
        dataset_files=[run / "answer_records.jsonl.gz"],
        inputs={"generation_runs": [p.name for p in gens], "score_runs": [p.name for p in scores], "private_archive": archive, "note": "answers and per-item folders are archived outside git"},
        outputs=outputs, counts={"records": len(gz_read(run / "answer_records.jsonl.gz")), "arms": len(gens)})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["extract", "analyze", "manifest", "answers-extract", "answers-analyze", "answers-manifest"])
    ap.add_argument("run", type=Path, nargs="?")
    ap.add_argument("--scores", type=Path, nargs="*")
    ap.add_argument("--gens", type=Path, nargs="*")
    ap.add_argument("--out", type=Path)
    ap.add_argument("--sets", type=Path, default=C.REPO / ".benchmarks/dataset-v2/t3-sets.json")
    ap.add_argument("--old-scores", type=Path)
    ap.add_argument("--old-gen", type=Path)
    ap.add_argument("--archive-json", type=Path)
    ap.add_argument("--started", default=None)
    ap.add_argument("--arms", nargs="*")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    if a.cmd == "extract":
        cmd_extract(a.scores, a.gens, a.out, a.sets, a.old_scores, a.old_gen)
    elif a.cmd == "analyze":
        cmd_analyze(a.run, a.check)
    elif a.cmd == "answers-extract":
        cmd_answers_extract(a.arms, a.out)
    elif a.cmd == "answers-analyze":
        cmd_answers_analyze(a.run, a.check)
    elif a.cmd == "answers-manifest":
        cmd_answers_manifest(a.run, a.scores, a.gens, a.started or C.now_iso(), json.loads(a.archive_json.read_text()) if a.archive_json else {})
    else:
        cmd_manifest(a.run, a.scores, a.gens, a.started or C.now_iso(), json.loads(a.archive_json.read_text()) if a.archive_json else {})
    return 0


if __name__ == "__main__":
    sys.exit(main())
