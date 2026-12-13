#!/usr/bin/env python3
"""Goal 5b: before/after freshness on the deployed build, with intervals.

    python3 eval/streaming/report_5b.py --before <Goal 5 first run dir> --after <5b main run dir> [--repeat <5b repeat dir>] \
        --logs <archive logs root> --out <results dir>

before  = the Goal 5 first run (hand-patched production, 8 s metadata limit): every reel, failures included.
after   = the first attempt of every video on the deployed build (master 0ef9b6e7).
repeat  = later attempts of some videos (failed or incomplete). They are extra attempts: counted in "all attempts" rows, never replacing the first result.

Definitions follow report.py (time zero = Reel.createdAt; playable = follow-up media outbox event; searchable = first reader-visible probe tick).
Success rate = indexed reels / attempts, Wilson 95 % interval, failed attempts counted. Percentile intervals: bootstrap (10 000 resamples, seed 5) on p50.
Groups: 100 s clips (shortLane), 5-9 min clips (short), 15-60 min talks (long).
"""
import argparse, csv, glob, json, math, os, random, sys

sys.path.insert(0, os.path.dirname(__file__))
import report as R  # row_stages, corrected, q, STAGES

GROUPS = [("shortLane", "100 s clips"), ("short", "5-9 min clips"), ("long", "15-60 min talks")]


def wilson(k, n, z=1.96):
    if n == 0: return (None, None)
    p = k / n; d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def boot_p50(v, seed=5, b=10000):
    if len(v) < 2: return (None, None)
    rng = random.Random(seed); n = len(v); meds = []
    for _ in range(b):
        s = sorted(v[rng.randrange(n)] for _ in range(n)); meds.append(s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)
    meds.sort(); return (meds[int(0.025 * b)], meds[int(0.975 * b) - 1])


def load(d, logs=None):
    out = []; fix = R.corrections(d); logdir = os.path.join(logs, os.path.basename(os.path.normpath(d))) if logs else None
    for line in open(os.path.join(d, "freshness.jsonl")):
        if not line.strip(): continue
        r = R.corrected(json.loads(line), fix); st = R.row_stages(r)
        if st is None: st = {"toPlayable": None, "toSearchable": None, "stages": {}, "clamped": False, "indexFailed": True}
        out.append({**r, **st, "_logdir": logdir})
    return out


def f(x, nd=1): return "" if x is None else round(x, nd)


def stats(rows):
    """rows = attempts of one group."""
    n = len(rows); ok = [r for r in rows if r["toSearchable"] is not None]
    lo, hi = wilson(len(ok), n)
    play = [r["toPlayable"] for r in rows if r["toPlayable"] is not None]; srch = [r["toSearchable"] for r in ok]
    ratio = [r["toSearchable"] / r["durationSeconds"] for r in ok]
    pl_ci, sr_ci = boot_p50(play), boot_p50(srch)
    tot = sum(srch)
    return {
        "attempts": n, "indexed": len(ok), "failed": n - len(ok), "success_rate": f(len(ok) / n if n else None, 3), "wilson95_lo": f(lo, 3), "wilson95_hi": f(hi, 3),
        "playable_p50_s": f(R.q(play, .5)), "playable_p50_ci_lo": f(pl_ci[0]), "playable_p50_ci_hi": f(pl_ci[1]), "playable_p95_s": f(R.q(play, .95)), "playable_max_s": f(max(play) if play else None),
        "searchable_p50_s": f(R.q(srch, .5)), "searchable_p50_ci_lo": f(sr_ci[0]), "searchable_p50_ci_hi": f(sr_ci[1]), "searchable_p95_s": f(R.q(srch, .95)), "searchable_max_s": f(max(srch) if srch else None),
        "searchable_over_duration_p50": f(R.q(ratio, .5), 3), "searchable_over_duration_p95": f(R.q(ratio, .95), 3),
        "reels_per_hour_one_at_a_time": f(len(ok) / (tot / 3600) if tot else None, 2),
        "metadata_degraded_attempts": sum(r.get("metadataDegradedAttempts") or 0 for r in rows),
        "sql_probes": sum((r.get("probe") or {}).get("probes", 0) for r in rows), "sql_violations": sum((r.get("probe") or {}).get("violations", 0) for r in rows),
        "qdrant_probes": sum(((r.get("qdrantProbe") or {}).get("summary") or {}).get("probes", 0) for r in rows),
        "qdrant_violations": sum(((r.get("qdrantProbe") or {}).get("summary") or {}).get("violations", 0) for r in rows),
    }


def shares(rows):
    ok = [r for r in rows if r["toSearchable"] is not None]; tot = sum(r["toSearchable"] for r in ok)
    return {s: round(100 * sum((r["stages"].get(s) or 0) for r in ok) / tot, 1) for s in R.STAGES} if tot else {}


def failure_reason(r):
    """Stage and error of the last index attempt, from the archived rows. The Goal 5 first run did not select last_error, so its text is empty."""
    fn = glob.glob(os.path.join(r.get("_logdir") or "", f"*-{r['guid'][:8]}.rows.json"))
    if not fn: return "no archived attempt rows"
    att = json.load(open(fn[0])).get("attempts") or []
    if not att: return "no index attempt row"
    a = att[-1]; err = (a.get("last_error") or "").strip()
    return f"{a.get('status')} at {a.get('stage')}: " + (err if err else "no error text in the Goal 5 first-run rows; its NOTES.md attributes all 13 failures to the 8 s metadata call timeout (service logs), not re-checked per row")


def dispatch_lags(logs_dirs):
    """Seconds between an outbox event's nextAttemptAt and its publishedAt, for events that were created with a later due time."""
    import datetime
    p = lambda s: datetime.datetime.fromisoformat(s).timestamp()
    lags = []
    for d in logs_dirs:
        for fn in glob.glob(os.path.join(d, "*.rows.json")):
            for e in json.load(open(fn)).get("outbox", []):
                if not e.get("publishedAt") or not e.get("nextAttemptAt"): continue
                delay = p(e["nextAttemptAt"]) - p(e["createdAt"])
                if delay > 60: lags.append({"event": e["eventType"], "delay_s": round(delay, 1), "lag_s": round(p(e["publishedAt"]) - p(e["nextAttemptAt"]), 2), "file": os.path.basename(fn)})
    return lags


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--before", required=True); ap.add_argument("--after", required=True); ap.add_argument("--repeat"); ap.add_argument("--logs", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--no-figures", action="store_true")
    ap.add_argument("--exclude", default="", help="comma-separated video guid prefixes dropped from --after (e.g. a reel whose probes were interrupted); use a separate --out")
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    before = load(a.before, a.logs); after = load(a.after, a.logs)
    skip = tuple(x for x in a.exclude.split(",") if x)
    if skip: after = [r for r in after if not r["guid"].startswith(skip)]
    repeat = load(a.repeat, a.logs) if a.repeat else []
    before_ids = {r["guid"] for r in before}
    rows_out = []
    for key, label in GROUPS:
        for series, rows in (("before fix (Goal 5 first run)", before), ("after fix, first attempt per video", after),
                             ("after fix, same videos as before only", [r for r in after if r["guid"] in before_ids]), ("after fix, all attempts incl. repeats", after + repeat)):
            g = [r for r in rows if r["group"] == key]
            if g: rows_out.append({"group": label, "series": series, **stats(g)})
    cols = list(rows_out[0].keys())
    with open(os.path.join(a.out, "table_before_after.csv"), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=cols); w.writeheader(); w.writerows(rows_out)
    # stage shares
    sh = []
    for key, label in GROUPS:
        for series, rows in (("before", before), ("after", after)):
            g = [r for r in rows if r["group"] == key]; s = shares(g)
            if s: sh.append({"group": label, "series": series, "indexed_reels": sum(1 for r in g if r["toSearchable"] is not None), **s})
    if sh:
        with open(os.path.join(a.out, "table_stage_shares_before_after.csv"), "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(sh[0].keys())); w.writeheader(); w.writerows(sh)
    # per attempt list (failures stated)
    with open(os.path.join(a.out, "table_attempts.csv"), "w", newline="") as fh:
        w = csv.writer(fh); w.writerow(["run", "group", "video", "minutes", "indexed", "playable_s", "searchable_s", "searchable_over_duration", "failure"])
        for run, rows in (("before", before), ("after", after), ("after-repeat", repeat)):
            for r in rows:
                ok = r["toSearchable"] is not None
                w.writerow([run, r["group"], r["guid"][:8], round(r["durationSeconds"] / 60, 1), "yes" if ok else "no", f(r["toPlayable"]), f(r["toSearchable"]), f(r["toSearchable"] / r["durationSeconds"], 3) if ok else "", "" if ok else failure_reason(r)])
    lags = dispatch_lags([os.path.join(a.logs, os.path.basename(os.path.normpath(d))) for d in (a.after, a.repeat) if d])
    json.dump({"delayed_events": len(lags), "lag_s_max": max((l["lag_s"] for l in lags), default=None),
               "lag_s_p50": R.q([l["lag_s"] for l in lags], .5) if lags else None, "poll_interval_s": 30, "events": lags}, open(os.path.join(a.out, "outbox_dispatch_lag.json"), "w"), indent=1)
    print(open(os.path.join(a.out, "table_before_after.csv")).read())
    print("outbox delayed events:", len(lags), "max lag s:", max((l["lag_s"] for l in lags), default=None))
    if a.no_figures: return
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    col = {"shortLane": "#2a9d8f", "short": "#e9a23b", "long": "#4361ee"}
    fig, ax = plt.subplots(figsize=(9, 5.2))
    for series, rows, ls in (("before", before, "--"), ("after", after + repeat if False else after, "-")):
        for key, label in GROUPS:
            g = [r for r in rows if r["group"] == key]; n = len(g)
            if not n: continue
            t = sorted(r["toSearchable"] for r in g if r["toSearchable"] is not None)
            xs = [0] + t + [max(t) * 1.15 if t else 1]; ys = [0] + [(i + 1) / n for i in range(len(t))] + [len(t) / n]
            ax.step(xs, ys, where="post", ls=ls, color=col[key], lw=2, label=f"{label}, {series} ({len(t)}/{n} indexed)")
    ax.set_xscale("log"); ax.set_xlabel("time to searchable after upload (s, log scale)"); ax.set_ylabel("share of all attempts searchable (failed attempts never reach 1)")
    ax.set_xlim(30, 5000); ax.set_ylim(0, 1.02); ax.grid(alpha=.3, which="both"); ax.legend(fontsize=7.5, loc="upper left"); ax.set_title("Time to searchable: before fix (dashed) vs after fix (solid)")
    fig.tight_layout(); fig.savefig(os.path.join(a.out, "fig_cdf_before_after.png"), dpi=160); plt.close(fig)
    if sh:
        fig, ax = plt.subplots(figsize=(11.5, 4.8)); labels = [f"{s['group']}\n{s['series']}" for s in sh]; bottoms = [0] * len(sh)
        pal = ["#bdbdbd", "#8d99ae", "#a8dadc", "#4361ee", "#2a9d8f", "#e9a23b", "#e76f51", "#6d597a"]
        for i, st in enumerate(R.STAGES):
            vals = [s[st] for s in sh]; ax.bar(range(len(sh)), vals, bottom=bottoms, label=st, color=pal[i]); bottoms = [b + v for b, v in zip(bottoms, vals)]
        ax.set_xticks(range(len(sh))); ax.set_xticklabels(labels, fontsize=7.5); ax.set_ylabel("% of time to searchable (indexed reels)"); ax.legend(fontsize=7.5, loc="center left", bbox_to_anchor=(1.01, 0.5)); ax.set_title("Stage shares, before vs after")
        fig.tight_layout(); fig.savefig(os.path.join(a.out, "fig_stage_shares_before_after.png"), dpi=160); plt.close(fig)


main()
