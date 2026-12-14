"""Goal 9A, items 4 to 6: paired freshness tests, cost model and zero-event bounds from the committed streaming runs.

Per-video timings are the committed table_attempts.csv rows (written by eval/streaming/report_5b.py from freshness.jsonl and the stage
logs); every row is cross-checked against freshness.jsonl (video, group, duration, indexed or failed) and the run stops on a mismatch.
Where the 5c NOTES say a reel was interrupted (its timing is unreliable but it did index) the timing analyses read the
excluding-interrupted-reel tables and the outcome analyses count that reel as indexed.
"""
from __future__ import annotations

import csv
import json
import math
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "eval" / "stats"))

import velora_stats as S  # noqa: E402
import velora_stats_ext as X  # noqa: E402

STREAM = REPO / "eval" / "results" / "streaming"
RUN_DIRS = {"first": "20261210T025923Z", "5b": "20261211T1015Z-5b", "5c-groq": "20261212T1437Z-5c-groq", "5c-cloudflare": "20261212T2046Z-5c-cloudflare",
            "5c-fault": "20261212T0924Z-5c-fault"}
GROUPS = {"shortLane": "100 s clips", "short": "5-9 min clips", "long": "15-60 min talks"}
ALL_ATTEMPTS = "after fix, all attempts incl. repeats"
BEFORE_SERIES = "before fix (Goal 5 first run)"


class InputMismatch(Exception):
    pass


def _read_csv(path: Path) -> list[dict]:
    with path.open() as fh:
        return list(csv.DictReader(fh))


def _num(s: str) -> float | None:
    return float(s) if s not in ("", None) else None


def load_jsonl(run: str) -> dict[str, dict]:
    rows = [json.loads(line) for line in (STREAM / RUN_DIRS[run] / "freshness.jsonl").read_text().splitlines() if line.strip()]
    by = {r["guid"][:8]: r for r in rows}
    if len(by) != len(rows):
        raise InputMismatch(f"{run}: video id prefixes are not unique")
    return by


def _check_table(run: str, table_rows: list[dict], jsonl: dict[str, dict], which: str) -> None:
    for r in table_rows:
        j = jsonl.get(r["video"])
        if j is None:
            raise InputMismatch(f"{run} {which}: video {r['video']} is not in freshness.jsonl")
        if j["group"] != r["group"]:
            raise InputMismatch(f"{run} {which}: group of {r['video']} differs")
        if abs(round(j["durationSeconds"] / 60, 1) - float(r["minutes"])) > 1e-9:
            raise InputMismatch(f"{run} {which}: duration of {r['video']} differs")
        if (j.get("failed") is None) != (r["indexed"] == "yes"):
            raise InputMismatch(f"{run} {which}: indexed flag of {r['video']} differs from freshness.jsonl")


def load_runs() -> dict:
    """-> {"outcome": {run: {video: {...}}}, "timing": {run: {video: {...}}}, ...}"""
    out: dict = {"outcome": {}, "timing": {}, "jsonl": {}, "interrupted": {}}
    five_b = _read_csv(STREAM / RUN_DIRS["5b"] / "table_attempts.csv")
    first_json = load_jsonl("first")
    before = [r for r in five_b if r["run"] == "before"]
    _check_table("first", before, first_json, "before rows (from the 5b table)")
    if {r["video"] for r in before} != set(first_json):
        raise InputMismatch("the 'before' rows are not exactly the first run's videos")
    for other in ("5c-groq", "5c-cloudflare"):
        if [r for r in _read_csv(STREAM / RUN_DIRS[other] / "table_attempts.csv") if r["run"] == "before"] != before:
            raise InputMismatch(f"{other}: its 'before' rows differ from the 5b table's")
    out["jsonl"]["first"] = first_json

    def build(run: str, rows_full: list[dict], rows_timing: list[dict], jsonl: dict) -> None:
        out["jsonl"][run] = jsonl
        out["interrupted"][run] = sorted(v for v, j in jsonl.items() if j.get("error"))
        out["outcome"][run] = {v: {"group": j["group"], "duration_s": j["durationSeconds"], "indexed": j.get("failed") is None, "interrupted": bool(j.get("error"))}
                               for v, j in jsonl.items()}
        out["timing"][run] = {r["video"]: {"group": r["group"], "duration_s": jsonl[r["video"]]["durationSeconds"], "indexed": r["indexed"] == "yes",
                                           "playable_s": _num(r["playable_s"]), "searchable_s": _num(r["searchable_s"])} for r in rows_timing}

    out["outcome"]["first"] = {v: {"group": j["group"], "duration_s": j["durationSeconds"], "indexed": j.get("failed") is None, "interrupted": False} for v, j in first_json.items()}
    out["interrupted"]["first"] = []
    out["timing"]["first"] = {r["video"]: {"group": r["group"], "duration_s": first_json[r["video"]]["durationSeconds"], "indexed": r["indexed"] == "yes",
                                           "playable_s": _num(r["playable_s"]), "searchable_s": _num(r["searchable_s"])} for r in before}
    jb = load_jsonl("5b")
    after_b = [r for r in five_b if r["run"] == "after"]
    _check_table("5b", after_b, jb, "after rows")
    if {r["video"] for r in after_b} != set(jb):
        raise InputMismatch("5b: the 'after' rows are not exactly the freshness.jsonl videos")
    build("5b", after_b, after_b, jb)
    for run in ("5c-groq", "5c-cloudflare"):
        j = load_jsonl(run)
        full = [r for r in _read_csv(STREAM / RUN_DIRS[run] / "table_attempts.csv") if r["run"] == "after"]
        excl = [r for r in _read_csv(STREAM / RUN_DIRS[run] / "excluding-interrupted-reel" / "table_attempts.csv") if r["run"] == "after"]
        _check_table(run, full, j, "after rows")
        _check_table(run, excl, j, "excluding-interrupted-reel after rows")
        if {r["video"] for r in full} != set(j):
            raise InputMismatch(f"{run}: the 'after' rows are not exactly the freshness.jsonl videos")
        dropped = {r["video"] for r in full} - {r["video"] for r in excl}
        if dropped != {v for v, x in j.items() if x.get("error")}:
            raise InputMismatch(f"{run}: the excluding-interrupted-reel table drops {sorted(dropped)}, freshness.jsonl marks {sorted(v for v, x in j.items() if x.get('error'))}")
        by_full = {r["video"]: r for r in full}
        if any(by_full[r["video"]] != r for r in excl):
            raise InputMismatch(f"{run}: a row of the excluding-interrupted-reel table differs from the full table")
        build(run, full, excl, j)
    return out


# ------------------------------------------------------------------ item 4


def paired_searchable(data: dict, a: str, b: str, *, resamples: int, seed: int, extra: bool = False) -> list[dict]:
    """Per group: videos indexed (searchable time known) in both runs; shift = b minus a in seconds."""
    rows = []
    ta, tb = data["timing"][a], data["timing"][b]
    for key, label in GROUPS.items():
        vids = sorted(v for v in ta if v in tb and ta[v]["group"] == key and ta[v]["searchable_s"] is not None and tb[v]["searchable_s"] is not None)
        row = {"comparison": f"{b} minus {a}", "group": label, "metric": "searchable_s", "n_pairs": len(vids), "extra": extra}
        if not vids:
            rows.append({**row, "note": f"no video indexed in both runs ({sum(1 for v in tb if tb[v]['group'] == key and tb[v]['indexed'])} indexed in {b}, "
                                        f"{sum(1 for v in ta if ta[v]['group'] == key and ta[v]['indexed'])} in {a})"})
            continue
        d = [tb[v]["searchable_s"] - ta[v]["searchable_s"] for v in vids]
        w = X.wilcoxon_signed_rank(d)
        hl = X.hodges_lehmann_ci(d, resamples=resamples, seed=seed)
        faster = sum(1 for x in d if x < 0)
        rows.append({**row, "median_a_s": S._quantile(sorted(ta[v]["searchable_s"] for v in vids), 0.5), "median_b_s": S._quantile(sorted(tb[v]["searchable_s"] for v in vids), 0.5),
                     "hl_shift_s": hl["estimate"], "hl_ci_lo_s": hl["lo"], "hl_ci_hi_s": hl["hi"], "videos_faster_in_b": faster, "videos_slower_in_b": sum(1 for x in d if x > 0),
                     "w_plus": w["w_plus"], "w_minus": w["w_minus"], "n_nonzero": w["n_nonzero"], "p_exact": w["p"],
                     "min_possible_p": 2 / 2 ** w["n_nonzero"] if w["n_nonzero"] else None, "note": ""})
    tested = [r for r in rows if r.get("p_exact") is not None]
    if tested:
        h = S.holm_correction([r["p_exact"] for r in tested])
        for r, adj in zip(tested, h["adjusted"]):
            r["p_holm_across_groups"] = adj
    return rows


def mcnemar_rows(data: dict, a: str, b: str) -> list[dict]:
    """Exact McNemar on indexed (yes) versus failed (no), on the videos both runs processed. a_only = indexed in a only."""
    oa, ob = data["outcome"][a], data["outcome"][b]
    common = sorted(set(oa) & set(ob))
    rows = []
    for key, label in [(None, "all videos")] + list(GROUPS.items()):
        vids = [v for v in common if key is None or oa[v]["group"] == key]
        if not vids:
            continue
        ia, ib = [oa[v]["indexed"] for v in vids], [ob[v]["indexed"] for v in vids]
        t = S.mcnemar_test(ia, ib, exact=True)
        rows.append({"comparison": f"{a} vs {b}", "group": label, "n_videos": len(vids), "indexed_in_a": sum(ia), "indexed_in_b": sum(ib), "both_indexed": sum(1 for x, y in zip(ia, ib) if x and y),
                     "a_only": t["a_only"], "b_only": t["b_only"], "neither": sum(1 for x, y in zip(ia, ib) if not x and not y), "discordant": t["discordant"],
                     "p_exact": t["p"], "interrupted_reels_counted_as_indexed": ";".join(sorted(set(data["interrupted"][a]) | set(data["interrupted"][b])) and
                                                                                         [v for v in vids if v in set(data["interrupted"][a]) | set(data["interrupted"][b])])})
    return rows


# ------------------------------------------------------------------ item 5


def cost_points(data: dict, runs=("5b", "5c-groq", "5c-cloudflare")) -> list[dict]:
    pts = []
    for run in runs:
        for v, t in sorted(data["timing"][run].items()):
            if t["indexed"] and t["searchable_s"] is not None and t["playable_s"] is not None:
                pts.append({"run": run, "video": v, "group": t["group"], "duration_s": t["duration_s"], "playable_s": t["playable_s"], "searchable_s": t["searchable_s"]})
    return pts


def cost_model(points: list[dict], *, resamples: int, seed: int) -> tuple[list[dict], list[dict]]:
    fitters = {"OLS": X.ols_fit, "Theil-Sen": X.theil_sen_fit}
    out, resid = [], []
    scopes = [("pooled (5b + both final arms)", points)] + [(r, [p for p in points if p["run"] == r]) for r in dict.fromkeys(p["run"] for p in points)]
    for metric in ("searchable_s", "playable_s"):
        for scope, pts in scopes:
            x, y, cl = [p["duration_s"] for p in pts], [p[metric] for p in pts], [p["video"] for p in pts]
            for method, fitter in fitters.items():
                r = X.cluster_bootstrap_fit(x, y, cl, fitter, resamples=resamples, seed=seed)
                e = r["estimate"]
                out.append({"metric": metric, "scope": scope, "method": method, "n_attempts": len(pts), "n_videos": r["clusters"],
                            "fixed_overhead_a_s": e["a"], "a_lo": r["a_lo"], "a_hi": r["a_hi"],
                            "seconds_per_video_minute_b": 60 * e["b"], "b_lo": None if r["b_lo"] is None else 60 * r["b_lo"], "b_hi": None if r["b_hi"] is None else 60 * r["b_hi"],
                            "r2": e["r2"], "r2_lo": r["r2_lo"], "r2_hi": r["r2_hi"], "undefined_resamples": r["undefined"], "resamples": resamples, "seed": seed})
                for p in pts:
                    fit = e["a"] + e["b"] * p["duration_s"]
                    resid.append({"metric": metric, "scope": scope, "method": method, "run": p["run"], "video": p["video"], "group": GROUPS[p["group"]],
                                  "duration_s": p["duration_s"], "observed_s": p[metric], "fitted_s": fit, "residual_s": p[metric] - fit})
    return out, resid


# ------------------------------------------------------------------ item 6


def attempts_monitored(data: dict) -> list[dict]:
    """Attempts monitored per run (the all-attempts series of each table_before_after.csv) and the probe violations seen in them."""
    rows = []
    for run in ("first", "5b", "5c-groq", "5c-cloudflare"):
        table = _read_csv(STREAM / RUN_DIRS["5b" if run == "first" else run] / "table_before_after.csv")
        series = BEFORE_SERIES if run == "first" else ALL_ATTEMPTS
        sel = [r for r in table if r["series"] == series]
        n = sum(int(r["attempts"]) for r in sel)
        viol = sum(int(r["sql_violations"]) + int(r["qdrant_violations"]) for r in sel)
        j = data["jsonl"][run]
        j_viol = sum(((x.get("probe") or {}).get("violations") or 0) + (((x.get("qdrantProbe") or {}).get("summary") or {}).get("violations") or 0) for x in j.values())
        rows.append({"run": run, "attempts_all_attempts_series": n, "violations_in_series": viol, "attempts_in_freshness_jsonl": len(j), "violations_in_freshness_jsonl": j_viol,
                     "repeat_attempts_from_unlisted_repeat_run": n - len(j), "series": series, "source": f"{RUN_DIRS['5b' if run == 'first' else run]}/table_before_after.csv"})
    return rows


def fault_trials() -> tuple[list[dict], dict]:
    """Trials per build excluding baseline and control, as fault_scenarios.csv counts them, and the trials the harness left out of the table."""
    builds = {"build before the fix (first run)": "first", "fixed build (5c-fault)": "5c-fault"}
    rows, detail = [], {}
    for label, run in builds.items():
        d = STREAM / RUN_DIRS[run]
        trials = [json.loads(line) for line in (d / "fault_trials.jsonl").read_text().splitlines() if line.strip()]
        scen = {r["scenario"]: r for r in _read_csv(d / "fault_scenarios.csv")}

        def event(t: dict) -> bool:
            return (not t.get("settled")) or ((t.get("parity") or {}).get("divergence") or 0) > 0 or ((t.get("probe") or {}).get("violations") or 0) > 0

        counted, left_out = [], []
        for t in trials:
            if t["scenario"] in ("baseline", "control"):
                continue
            if t["scenario"] == "duplicate" and t.get("pass") == "first":
                left_out.append(t)  # the 120 s window runs the harness reran; fault_scenarios.csv does not count them
            else:
                counted.append(t)
        by: dict[str, int] = {}
        for t in counted:
            by[t["scenario"]] = by.get(t["scenario"], 0) + 1
        for name, n in by.items():
            if int(scen[name]["trials"]) != n:
                raise InputMismatch(f"{run}: {name} has {n} counted trials but fault_scenarios.csv says {scen[name]['trials']}")
        rec = sum(int(scen[n]["recovered"]) for n in by)
        events = sum(1 for t in counted if event(t))
        if events != len(counted) - rec:
            raise InputMismatch(f"{run}: events {events} disagree with the recovered counts {len(counted) - rec}")
        rows.append({"build": label, "trials_counted": len(counted), "events": events, "scenarios": ";".join(f"{k}={v}" for k, v in sorted(by.items())),
                     "left_out_trials": len(left_out), "left_out_events": sum(1 for t in left_out if event(t)), "source": f"{RUN_DIRS[run]}/fault_trials.jsonl + fault_scenarios.csv"})
    return rows, {}


def bound_row(scope: str, basis: str, n: int, events: int) -> dict:
    ub = X.clopper_pearson_upper(events, n)
    return {"scope": scope, "basis": basis, "n": n, "events": events, "upper_95_one_sided": ub, "upper_95_percent": round(100 * ub, 1)}


def zero_event_rows(data: dict) -> tuple[list[dict], list[dict], list[dict]]:
    """-> (bound rows, claim check rows, supporting counts)"""
    att = attempts_monitored(data)
    tot = {r["run"]: r["attempts_all_attempts_series"] for r in att}
    ev = {r["run"]: r["violations_in_series"] for r in att}
    jn = {r["run"]: r["attempts_in_freshness_jsonl"] for r in att}
    after = ("5b", "5c-groq", "5c-cloudflare")
    ft, _ = fault_trials()
    rows = []
    for r in att:
        rows.append(bound_row(f"attempts monitored: {r['run']}", "all-attempts series of the run's table", r["attempts_all_attempts_series"], r["violations_in_series"]))
    rows.append(bound_row("attempts monitored: all four runs", "all-attempts series", sum(tot.values()), sum(ev.values())))
    rows.append(bound_row("attempts monitored: after the fixes (5b + 5c-groq + 5c-cloudflare)", "all-attempts series", sum(tot[r] for r in after), sum(ev[r] for r in after)))
    rows.append(bound_row("attempts monitored: all four runs", "reels in the listed runs' freshness.jsonl only", sum(jn.values()), sum(r["violations_in_freshness_jsonl"] for r in att)))
    rows.append(bound_row("attempts monitored: after the fixes", "reels in the listed runs' freshness.jsonl only", sum(jn[r] for r in after), sum(next(a for a in att if a["run"] == r)["violations_in_freshness_jsonl"] for r in after)))
    for r in ft:
        rows.append(bound_row(f"fault trials: {r['build']}", "trials counted by fault_scenarios.csv, baseline and control excluded", r["trials_counted"], r["events"]))
    n_ft = sum(r["trials_counted"] for r in ft)
    rows.append(bound_row("fault trials: both builds", "trials counted by fault_scenarios.csv", n_ft, sum(r["events"] for r in ft)))
    first = ft[0]
    rows.append(bound_row("fault trials: build before the fix, including the duplicate trials the harness left out", "adds the 5 first-pass duplicate trials (2 did not settle in the 120 s window)",
                          first["trials_counted"] + first["left_out_trials"], first["events"] + first["left_out_events"]))
    # indexing outcome of the final arms
    for run in ("5c-groq", "5c-cloudflare"):
        o = data["outcome"][run]
        first_vids = set(data["outcome"]["first"])
        rows.append(bound_row(f"index failures: {run}, the 30 videos of the first run", "indexed = not failed in freshness.jsonl (interrupted reels count as indexed)",
                              len(first_vids), sum(1 for v in first_vids if not o[v]["indexed"])))
    both = sum(len(set(data["outcome"][r]) & set(data["outcome"]["first"])) for r in ("5c-groq", "5c-cloudflare"))
    rows.append(bound_row("index failures: both final arms together, first-run videos", "60 attempts", both,
                          sum(1 for r in ("5c-groq", "5c-cloudflare") for v in set(data["outcome"]["first"]) if not data["outcome"][r][v]["indexed"])))
    ub = {(r["scope"], r["basis"]): r for r in rows}
    claims = []

    def claim(text: str, claimed_n: int | None, claimed_pct: float | None, n: int, events: int, where: str) -> None:
        pct = round(100 * X.clopper_pearson_upper(events, n), 1)
        n_ok = claimed_n is None or claimed_n == n
        p_ok = claimed_pct is None or claimed_pct == pct
        claims.append({"claim": text, "claimed_n": claimed_n, "computed_n": n, "claimed_upper_percent": claimed_pct, "computed_upper_percent": pct, "events": events,
                       "status": "confirmed" if n_ok and p_ok else "corrected", "where": where})

    claim("attempts monitored (all four runs)", 131, 2.3, sum(tot.values()), sum(ev.values()), "all-attempts series of each run's table_before_after.csv")
    claim("attempts monitored after the fixes", 101, 2.9, sum(tot[r] for r in after), sum(ev[r] for r in after), "5b + 5c-groq + 5c-cloudflare all-attempts series")
    claim("fault trials, both builds, baseline and control excluded", 52, 5.6, n_ft, sum(r["events"] for r in ft), "fault_scenarios.csv counting")
    claim("fault trials of the fixed build", 20, 13.9, ft[1]["trials_counted"], ft[1]["events"], "5c-fault fault_scenarios.csv")
    return rows, claims, att


def build_checks(att: list[dict]) -> dict:
    return {"repeat_attempts_total": sum(r["repeat_attempts_from_unlisted_repeat_run"] for r in att)}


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
