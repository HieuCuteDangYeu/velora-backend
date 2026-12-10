#!/usr/bin/env python3
"""Freshness tables and figures from freshness.jsonl (written by freshness.cjs).

    python3 eval/streaming/report.py <results dir> [--no-figures]

Time zero is Reel.createdAt (the database clock). Every stage boundary is a database timestamp; the client clock is not used here.
"searchable" = the first 200 ms probe tick at which the reel is reader-visible (active documents plus a ready projection); when no tick
saw it, the ready projection time, then Reel.indexCompletedAt. Groups: "short (<10 min)" = shortLane + short clips, "long (10-45 min)" = whole talks.
"""
import csv, json, sys, os, statistics

STAGES = ["media_queue", "media_processing", "index_wait", "evidence_transcribe_and_frames", "embed", "persist_and_gate", "project_to_qdrant", "activate"]

def q(v, p):
    s = sorted(v)
    if not s: return None
    i = (len(s) - 1) * p; lo, hi = int(i), min(int(i) + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (i - lo)

def row_stages(r):
    t = r["timestamps"]; p = r.get("probe") or {}
    t0 = t["reelCreated"]
    searchable = p.get("firstActiveAtMs") or t.get("projected") or t.get("indexCompleted")
    if t0 is None or searchable is None or t.get("playable") is None: return None
    ev = max(x for x in (t.get("transcribed"), t.get("framesDescribed")) if x is not None) if (t.get("transcribed") or t.get("framesDescribed")) else None
    marks = [("media_queue", t.get("mediaStarted")), ("media_processing", t["playable"]), ("index_wait", t.get("indexStarted")), ("evidence_transcribe_and_frames", ev),
             ("embed", t.get("embedded")), ("persist_and_gate", t.get("persisted")), ("project_to_qdrant", t.get("projected")), ("activate", searchable)]
    out, prev, clamped = {}, t0, False
    for name, at in marks:
        if at is None: out[name] = None; continue
        d = at - prev
        if d < 0: clamped = True; d = 0   # a stage that started before the previous one ended (parallel work): its time is already inside the previous stage
        out[name] = d / 1000.0; prev = max(prev, at)
    return {"toPlayable": (t["playable"] - t0) / 1000.0, "toSearchable": (searchable - t0) / 1000.0, "stages": out, "clamped": clamped}

def load(d):
    rows = []
    for l in open(os.path.join(d, "freshness.jsonl")):
        r = json.loads(l)
        if r.get("failed") or r.get("timedOut"): continue
        s = row_stages(r)
        if s: rows.append({**r, **s})
    return rows

def group_of(r): return "long (10-45 min)" if r["group"] == "long" else "short (<10 min)"

def table(rows):
    out = []
    for name, sel in (("short (<10 min)", lambda r: group_of(r) == "short (<10 min)"), ("long (10-45 min)", lambda r: group_of(r) == "long (10-45 min)"),
                      ("shortLane (clip 100 s, short media lane)", lambda r: r["group"] == "shortLane"), ("short clips (5-9 min, long media lane)", lambda r: r["group"] == "short"), ("all", lambda r: True)):
        g = [r for r in rows if sel(r)]
        if not g: continue
        play, srch = [r["toPlayable"] for r in g], [r["toSearchable"] for r in g]
        span = (max(r["timestamps"]["reelCreated"] + r["toSearchable"] * 1000 for r in g) - min(r["timestamps"]["reelCreated"] for r in g)) / 3.6e6
        out.append({"group": name, "reels": len(g), "playable_p50_s": round(q(play, .5), 1), "playable_p95_s": round(q(play, .95), 1), "playable_max_s": round(max(play), 1),
                    "searchable_p50_s": round(q(srch, .5), 1), "searchable_p95_s": round(q(srch, .95), 1), "searchable_max_s": round(max(srch), 1),
                    "sum_of_reel_times_h": round(sum(srch) / 3600, 2), "reels_per_hour_one_at_a_time": round(len(g) / (sum(srch) / 3600), 2),
                    "median_media_duration_s": round(statistics.median(r["durationSeconds"] for r in g))})
    return out

def shares(rows):
    out = []
    for name in ("short (<10 min)", "long (10-45 min)"):
        g = [r for r in rows if group_of(r) == name]
        if not g: continue
        tot = sum(r["toSearchable"] for r in g)
        out.append({"group": name, **{s: round(100 * sum((r["stages"].get(s) or 0) for r in g) / tot, 1) for s in STAGES}, "mean_total_s": round(tot / len(g), 1), "reels_with_clamped_stage": sum(r["clamped"] for r in g)})
    return out

def write_csv(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)

def figures(rows, d):
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(6.4, 4))
    for name, color in (("short (<10 min)", "#1b6ca8"), ("long (10-45 min)", "#c2571a")):
        v = sorted(r["toSearchable"] for r in rows if group_of(r) == name)
        if not v: continue
        ax.step(v, [(i + 1) / len(v) for i in range(len(v))], where="post", label=f"{name}, n={len(v)}", color=color, lw=2)
    ax.set_xlabel("time from reel created to searchable (s)"); ax.set_ylabel("share of reels"); ax.set_ylim(0, 1.02); ax.grid(alpha=.3); ax.legend(frameon=False)
    ax.set_title("Time to searchable, one reel at a time"); fig.tight_layout(); fig.savefig(os.path.join(d, "fig_cdf_time_to_searchable.png"), dpi=160); plt.close(fig)
    fig, ax = plt.subplots(figsize=(6.4, 4)); names = [n for n in ("short (<10 min)", "long (10-45 min)") if any(group_of(r) == n for r in rows)]
    colors = ["#8ab6d6", "#1b6ca8", "#c9d6df", "#e0a458", "#b5651d", "#7a9e7e", "#4f7cac", "#444444"]
    bottoms = [0] * len(names)
    for s, c in zip(STAGES, colors):
        vals = []
        for n in names:
            g = [r for r in rows if group_of(r) == n]; vals.append(sum((r["stages"].get(s) or 0) for r in g) / len(g))
        ax.bar(names, vals, bottom=bottoms, label=s.replace("_", " "), color=c); bottoms = [b + v for b, v in zip(bottoms, vals)]
    ax.set_ylabel("mean seconds per reel"); ax.legend(frameon=False, fontsize=7, loc="upper left"); ax.set_title("Where the time goes (mean per reel)")
    fig.tight_layout(); fig.savefig(os.path.join(d, "fig_stage_times_stacked.png"), dpi=160); plt.close(fig)

if __name__ == "__main__":
    d = sys.argv[1]; rows = load(d)
    if not rows: sys.exit("no completed reels")
    write_csv(os.path.join(d, "table_freshness.csv"), table(rows)); write_csv(os.path.join(d, "table_stage_shares.csv"), shares(rows))
    if "--no-figures" not in sys.argv: figures(rows, d)
    print(open(os.path.join(d, "table_freshness.csv")).read())
