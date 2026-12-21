#!/usr/bin/env python3
"""Goal 13B step 1: freshness of the Goal 13A ingestion run, analysed with the RQ1 method of Goal 9A.

    python3 -B eval/stats-13b/freshness13b.py [--out eval/results/freshness-v3/<ts>] [--run eval/results/freshness-v2/20261218T0942Z]

Time to playable and to searchable against video duration (OLS and Theil-Sen, seconds per video minute, intervals that resample whole videos), medians
and p90 by duration class with video-level bootstrap intervals, success rates (Wilson), and consistency violations with the one-sided 95% Clopper-Pearson
bound. Three populations: old (Goals 5b and 5c: the 5b, 5c-groq and 5c-cloudflare arms over 33 distinct videos, the pooled after-fix series of the paper's RQ1; the first run's 30 clips are the same set),
new (the 60 videos of Goal 13A) and pooled. Playable is the corrected definition of PREREG (see eval/dataset-v2/DEVIATIONS.md).
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common13b as C  # noqa: E402
import streaming9a as T  # noqa: E402

S, X = C.S, C.X
NEW_RUN = C.REPO / "eval/results/freshness-v2/20261218T0942Z"
OLD_ARMS = ("5b", "5c-groq", "5c-cloudflare")
CLASSES = [("short reel (3 min or less)", 0, 180.0), ("3 to 10 min", 180.0, 600.0), ("over 10 min", 600.0, 1e9)]
OUTPUTS = ["freshness_points.csv", "cost_model.csv", "by_duration_class.csv", "success_rates.csv", "consistency_bounds.csv", "t1_targets.csv", "summary.json"]


def old_points(sd: dict) -> list[dict]:
    pts = []
    for run in OLD_ARMS:
        for v, t in sorted(sd["timing"][run].items()):
            if t["indexed"] and t["searchable_s"] is not None and t["playable_s"] is not None:
                pts.append({"population": "old", "arm": run, "video": f"old:{v}", "duration_s": t["duration_s"], "playable_s": t["playable_s"], "searchable_s": t["searchable_s"]})
    return pts


def new_points(run: Path) -> list[dict]:
    pts = []
    for r in csv.DictReader(open(run / "t1_per_video.csv")):
        if r["failed"] not in ("", "False") or r["toPlayableS"] == "" or r["toSearchableS"] == "":
            continue
        pts.append({"population": "new", "arm": "13A", "video": f"new:{r['video']}", "duration_s": float(r["durationSeconds"]), "playable_s": float(r["toPlayableS"]),
                    "searchable_s": float(r["toSearchableS"]), "incident": r["incident"]})
    return pts


def scopes(old: list[dict], new: list[dict]) -> list[tuple[str, list[dict]]]:
    nv = lambda pts: len({p["video"] for p in pts})
    return [(f"old, {nv(old)} videos (5b + 5c-groq + 5c-cloudflare, pooled after-fix series)", old), ("old, Groq arm only (5c-groq, same transcription provider as the new run)", [p for p in old if p["arm"] == "5c-groq"]),
            (f"new, {nv(new)} videos (Goal 13A)", new), ("pooled old + new", old + new)]


def cost_rows(sc: list[tuple[str, list[dict]]]) -> list[dict]:
    out = []
    fit = {"OLS": X.ols_fit, "Theil-Sen": X.theil_sen_fit}
    for metric in ("playable_s", "searchable_s"):
        for name, pts in sc:
            x, y, cl = [p["duration_s"] for p in pts], [p[metric] for p in pts], [p["video"] for p in pts]
            for method, f in fit.items():
                r = X.cluster_bootstrap_fit(x, y, cl, f, resamples=C.RESAMPLES, seed=C.SEED)
                e = r["estimate"]
                out.append({"metric": metric, "scope": name, "method": method, "n_attempts": len(pts), "n_videos": r["clusters"], "fixed_overhead_a_s": e["a"], "a_lo": r["a_lo"], "a_hi": r["a_hi"],
                            "seconds_per_video_minute_b": 60 * e["b"], "b_lo": None if r["b_lo"] is None else 60 * r["b_lo"], "b_hi": None if r["b_hi"] is None else 60 * r["b_hi"],
                            "r2": e["r2"], "r2_lo": r["r2_lo"], "r2_hi": r["r2_hi"], "undefined_resamples": r["undefined"], "resamples": C.RESAMPLES, "seed": C.SEED})
    return out


def quant(xs: list[float], q: float) -> float:
    s = sorted(xs)
    return S._quantile(s, q)


PREREG_RESAMPLES, PREREG_SEED = 2_000, 20261218  # PREREG analysis plan: the target decisions use these; the RQ1 tables keep 10,000 / 20261207


def stat_ci(pts: list[dict], key: str, fn, *, prereg: bool = False) -> dict:
    return S.cluster_bootstrap_stat(pts, [p["video"] for p in pts], lambda rows: fn([r[key] for r in rows]),
                                    resamples=PREREG_RESAMPLES if prereg else C.RESAMPLES, seed=PREREG_SEED if prereg else C.SEED)


def class_rows(sc: list[tuple[str, list[dict]]]) -> list[dict]:
    out = []
    for name, pts in sc:
        for label, lo, hi in CLASSES:
            sub = [p for p in pts if lo < p["duration_s"] <= hi] if lo else [p for p in pts if p["duration_s"] <= hi]
            if not sub:
                continue
            row = {"scope": name, "duration_class": label, "n_attempts": len(sub), "n_videos": len({p["video"] for p in sub})}
            for key, short in (("playable_s", "playable"), ("searchable_s", "searchable")):
                m = stat_ci(sub, key, lambda v: S._quantile(sorted(v), 0.5))
                p9 = stat_ci(sub, key, lambda v: S._quantile(sorted(v), 0.9))
                row.update({f"{short}_median_s": m["estimate"], f"{short}_median_lo": m["lo"], f"{short}_median_hi": m["hi"], f"{short}_p90_s": p9["estimate"],
                            f"{short}_p90_lo": p9["lo"], f"{short}_p90_hi": p9["hi"], f"{short}_max_s": max(p[key] for p in sub)})
            out.append(row)
    return out


def outcome_counts(sd: dict, new_dir: Path) -> dict:
    old_n = old_ok = 0
    for run in OLD_ARMS:
        for v, o in sd["outcome"][run].items():
            old_n += 1
            old_ok += 1 if o["indexed"] else 0
    rows = list(csv.DictReader(open(new_dir / "t1_per_video.csv")))
    new_n = sum(int(r["attempts"]) for r in rows)
    new_failed = sum(1 for r in rows if r["failed"] not in ("", "False"))
    return {"old": (old_n, old_ok), "new": (new_n, new_n - new_failed), "videos_new": len(rows)}


def success_rows(oc: dict, jl: list[dict]) -> list[dict]:
    rows = []
    pool_n, pool_k = oc["old"][0] + oc["new"][0], oc["old"][1] + oc["new"][1]
    for name, (n, k) in (("old (3 after-fix arms, attempts)", oc["old"]), ("new (Goal 13A, attempts)", oc["new"]), ("pooled old + new", (pool_n, pool_k))):
        w = S.wilson_interval(k, n)
        rows.append({"scope": name, "attempts": n, "indexed": k, "failed": n - k, "rate": w["p"], "wilson_lo": w["lo"], "wilson_hi": w["hi"],
                     "one_sided_upper_95_failure_rate": X.clopper_pearson_upper(n - k, n)})
    timeouts = sum(1 for r in jl if r.get("failed"))
    rows.append({"scope": "new run: videos with a harness timeout or failure recorded", "attempts": len(jl), "indexed": len(jl) - timeouts, "failed": timeouts})
    return rows


def bound_rows(sd: dict, new_dir: Path) -> list[dict]:
    att = T.attempts_monitored(sd)
    old_n = sum(a["attempts_all_attempts_series"] for a in att if a["run"] in OLD_ARMS)
    old_ev = sum(a["violations_in_series"] for a in att if a["run"] in OLD_ARMS)
    rows = list(csv.DictReader(open(new_dir / "t1_per_video.csv")))
    new_n = sum(int(r["attempts"]) for r in rows)
    sql = sum(int(r["violations"]) for r in rows)
    qd = sum(int(r["qdrantViolations"]) for r in rows)
    ticks = sum(int(r["probeTicks"]) for r in rows)
    out = []
    for name, n, ev in (("old after-fix arms (5b + 5c-groq + 5c-cloudflare), attempts monitored", old_n, old_ev),
                        ("new run (Goal 13A), attempts monitored", new_n, sql + qd), ("pooled old + new, attempts monitored", old_n + new_n, old_ev + sql + qd)):
        ub = X.clopper_pearson_upper(ev, n)
        out.append({"scope": name, "n_attempts": n, "violations": ev, "upper_95_one_sided": ub, "upper_95_percent": round(100 * ub, 2)})
    out.append({"scope": "new run, detail", "n_attempts": new_n, "violations": sql + qd, "reader_visible_violations": sql, "qdrant_violations": qd, "probe_ticks": ticks,
                "note": "ticks inside one attempt are not independent, so the bound above uses attempts"})
    return out


def target_rows(new: list[dict]) -> list[dict]:
    """PREREG T1: short reels (<= 3 min): median time to playable <= 60 s and p90 time to searchable <= 300 s. Also without the two flagged videos."""
    out = []
    short = [p for p in new if p["duration_s"] <= 180.0]
    for label, sub in (("all short reels of the new run", short), ("short reels without the flagged incident videos", [p for p in short if not p.get("incident")])):
        m = stat_ci(sub, "playable_s", lambda v: S._quantile(sorted(v), 0.5), prereg=True)
        p9 = stat_ci(sub, "searchable_s", lambda v: S._quantile(sorted(v), 0.9), prereg=True)
        out.append({"population": label, "bootstrap": f"{PREREG_RESAMPLES} resamples, seed {PREREG_SEED} (PREREG)", "n_videos": len({p["video"] for p in sub}), "median_playable_s": m["estimate"], "median_playable_lo": m["lo"], "median_playable_hi": m["hi"],
                    "target_median_playable_s": 60, "met_median_playable": m["estimate"] <= 60, "confirmed_median_playable": m["hi"] <= 60, "p90_searchable_s": p9["estimate"], "p90_searchable_lo": p9["lo"], "p90_searchable_hi": p9["hi"],
                    "target_p90_searchable_s": 300, "met_p90_searchable": p9["estimate"] <= 300, "confirmed_p90_searchable": p9["hi"] <= 300})
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out")
    ap.add_argument("--run", default=str(NEW_RUN))
    args = ap.parse_args(argv)
    started = C.now_iso()
    ts = C.now_ts()
    out = Path(args.out) if args.out else C.REPO / "eval/results/freshness-v3" / ts
    out.mkdir(parents=True, exist_ok=True)
    new_dir = Path(args.run)
    sd = T.load_runs()
    old, new = old_points(sd), new_points(new_dir)
    sc = scopes(old, new)
    jl = [json.loads(l) for l in (new_dir / "freshness.jsonl").read_text().splitlines() if l.strip()]
    C.write_csv(out / "freshness_points.csv", [{k: v for k, v in p.items() if k != "incident"} | {"incident_flag": bool(p.get("incident"))} for p in old + new])
    C.write_csv(out / "cost_model.csv", cost_rows(sc))
    C.write_csv(out / "by_duration_class.csv", class_rows(sc))
    oc = outcome_counts(sd, new_dir)
    C.write_csv(out / "success_rates.csv", success_rows(oc, jl))
    C.write_csv(out / "consistency_bounds.csv", bound_rows(sd, new_dir))
    t1 = target_rows(new)
    C.write_csv(out / "t1_targets.csv", t1)
    (out / "summary.json").write_text(json.dumps({"old_points": len(old), "new_points": len(new), "outcome": {k: v for k, v in oc.items()}, "t1": t1}, indent=1, default=str) + "\n")
    inputs = {"new_run": C.tree_sha(new_dir, "*.json*") | {"note": "freshness.jsonl, playable.json, t1_summary.json"}, "new_per_video": C.sha_file(new_dir / "t1_per_video.csv"),
              "old_runs": {k: C.sha_file(T.STREAM / T.RUN_DIRS[k] / "freshness.jsonl") for k in ("first",) + OLD_ARMS}}
    C.write_manifest(out, goal="freshness-v3 (Goal 13B step 1: RQ1 method on the Goal 13A ingestion run)", command="python3 -B eval/stats-13b/freshness13b.py", started=started,
                     flags={"playableDefinition": "PREREG corrected (media-completion outbox event), see DEVIATIONS.md", "oldPopulation": list(OLD_ARMS), "durationClasses": [c[0] for c in CLASSES]},
                     models={"note": "no model: timing and probe data from the ingestion run"}, dataset_files=[new_dir / "t1_per_video.csv", new_dir / "freshness.jsonl"] + [T.STREAM / T.RUN_DIRS[k] / "freshness.jsonl" for k in OLD_ARMS],
                     inputs=inputs, outputs=OUTPUTS, counts={"old_attempts_with_timing": len(old), "new_attempts_with_timing": len(new)})
    print(json.dumps({"out": str(out.relative_to(C.REPO)), "old": len(old), "new": len(new)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
