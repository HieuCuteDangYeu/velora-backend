#!/usr/bin/env python3
"""Freshness tables and figures from freshness.jsonl (written by freshness.cjs).

    python3 eval/streaming/report.py <results dir> [--no-figures] [--rerun <results dir>]...

--rerun adds later runs of some long talks (after a production fix) as their own series. The first run's tables are unchanged.
For a talk run more than once, the latest run counts in the figures; every run is listed in table_rerun.csv.

Time zero is Reel.createdAt (the database clock). "playable" is corrected by fix_playable.py when <dir>/playable.json exists. Every stage boundary is a database timestamp; the client clock is not used here.
"searchable" = the first 200 ms probe tick at which the reel is reader-visible (active documents plus a ready projection); when no tick
saw it, the ready projection time, then Reel.indexCompletedAt. Groups: "short (<10 min)" = shortLane + short clips, "long (10-45 min)" = whole talks.
"""
import csv, json, sys, os, statistics

STAGES = ["media_queue", "media_processing", "media_evidence_and_index_wait", "evidence_transcribe_and_frames", "embed", "persist_and_gate", "project_to_qdrant", "activate"]

def q(v, p):
    s = sorted(v)
    if not s: return None
    i = (len(s) - 1) * p; lo, hi = int(i), min(int(i) + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (i - lo)

def row_stages(r):
    t = r["timestamps"]; p = r.get("probe") or {}
    t0 = t["reelCreated"]
    failed = bool(r.get("failed") or r.get("timedOut"))
    searchable = None if failed else (p.get("firstActiveAtMs") or t.get("projected") or t.get("indexCompleted"))
    if t0 is None or t.get("playable") is None: return None
    ev = max(x for x in (t.get("transcribed"), t.get("framesDescribed")) if x is not None) if (t.get("transcribed") or t.get("framesDescribed")) else None
    marks = [("media_queue", t.get("mediaStarted")), ("media_processing", t["playable"]), ("media_evidence_and_index_wait", t.get("indexStarted")), ("evidence_transcribe_and_frames", ev),
             ("embed", t.get("embedded")), ("persist_and_gate", t.get("persisted")), ("project_to_qdrant", t.get("projected")), ("activate", searchable)]
    marks = [(n, at) for n, at in marks if not (failed and n in ("embed", "persist_and_gate", "project_to_qdrant", "activate"))]
    out, prev, clamped = {}, t0, False
    for name, at in marks:
        if at is None: out[name] = None; continue
        d = at - prev
        if d < 0: clamped = True; d = 0   # a stage that started before the previous one ended (parallel work): its time is already inside the previous stage
        out[name] = d / 1000.0; prev = max(prev, at)
    return {"toPlayable": (t["playable"] - t0) / 1000.0, "toSearchable": None if searchable is None else (searchable - t0) / 1000.0, "stages": out, "clamped": clamped, "indexFailed": failed}

def corrections(d):
    path = os.path.join(d, "playable.json")
    return json.load(open(path)) if os.path.exists(path) else {}

def corrected(r, fix):
    """Apply fix_playable.py's values. When mediaStarted is unknown, queue and processing are reported together as processing."""
    c = fix.get(r["guid"])
    if c:
        r["timestamps"]["playable"] = c["playable"]; r["timestamps"]["mediaStarted"] = c["mediaStarted"]
    return r

def load(d):
    rows = []; fix = corrections(d)
    for l in open(os.path.join(d, "freshness.jsonl")):
        r = corrected(json.loads(l), fix)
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
        ok = [r for r in g if r["toSearchable"] is not None]
        play, srch = [r["toPlayable"] for r in g], [r["toSearchable"] for r in ok]
        f = lambda v, p: round(q(v, p), 1) if v else ""
        span = (sum(srch) / 3600) if srch else 0
        out.append({"group": name, "reels": len(g), "indexed_ok": len(ok), "index_failed": len(g) - len(ok),
                    "playable_p50_s": f(play, .5), "playable_p95_s": f(play, .95), "playable_max_s": round(max(play), 1),
                    "searchable_p50_s": f(srch, .5), "searchable_p95_s": f(srch, .95), "searchable_max_s": round(max(srch), 1) if srch else "",
                    "sum_of_searchable_times_h": round(span, 2) if srch else "", "reels_per_hour_one_at_a_time": round(len(ok) / span, 2) if srch else "",
                    "median_media_duration_s": round(statistics.median(r["durationSeconds"] for r in g))})
    return out

def shares(rows):
    out = []
    for name in ("short (<10 min)", "long (10-45 min)"):
        g = [r for r in rows if group_of(r) == name and r["toSearchable"] is not None]
        label = name
        if not g:
            g = [r for r in rows if group_of(r) == name]; label = name + " (indexing failed: stages up to the failure)"
            tot = sum(sum(v or 0 for v in r["stages"].values()) for r in g)
        else: tot = sum(r["toSearchable"] for r in g)
        if not g or not tot: continue
        out.append({"group": label, "reels": len(g), **{s_: round(100 * sum((r["stages"].get(s_) or 0) for r in g) / tot, 1) for s_ in STAGES}, "mean_total_s": round(tot / len(g), 1), "reels_with_clamped_stage": sum(r["clamped"] for r in g)})
    return out

def load_reruns(dirs):
    out = []
    for d in dirs:
        fix = corrections(d)
        for line in open(os.path.join(d, "freshness.jsonl")):
            if not line.strip(): continue
            r = corrected(json.loads(line), fix); st = row_stages(r)
            if st: out.append({**st, "guid": r["guid"], "group": r["group"], "durationSeconds": r["durationSeconds"], "run": os.path.basename(os.path.normpath(d)), "probe": r.get("probe") or {}})
    return out

def rerun_table(rows):
    return [{"run": r["run"], "video": r["guid"][:8], "minutes": round(r["durationSeconds"] / 60, 1), "indexed": "no" if r["indexFailed"] else "yes",
             "playable_s": round(r["toPlayable"], 1), "searchable_s": "" if r["toSearchable"] is None else round(r["toSearchable"], 1),
             "sql_probes": r["probe"].get("probes", ""), "sql_violations": r["probe"].get("violations", "")} for r in rows]

def rerun_summary(rows, name="long"):
    """One line over the talks that indexed, using each talk's latest attempt. Failed earlier attempts are not in these times."""
    final = latest(rows); ok = [r for r in final if r["toSearchable"] is not None]
    if not ok: return []
    play, srch = [r["toPlayable"] for r in ok], [r["toSearchable"] for r in ok]; tot = sum(srch)
    return [{"set": name, "videos": len(final), "indexed_ok": len(ok), "attempts": len(rows), "attempts_failed": sum(r["indexFailed"] for r in rows),
             "playable_p50_s": round(q(play, .5), 1), "playable_p95_s": round(q(play, .95), 1), "playable_max_s": round(max(play), 1),
             "searchable_p50_s": round(q(srch, .5), 1), "searchable_p95_s": round(q(srch, .95), 1), "searchable_max_s": round(max(srch), 1),
             "reels_per_hour_one_at_a_time": round(len(ok) / (tot / 3600), 2),
             **{"share_" + k: round(100 * sum((r["stages"].get(k) or 0) for r in ok) / tot, 1) for k in STAGES}}]

def latest(rows):
    return list({r["guid"]: r for r in sorted(rows, key=lambda r: r["run"])}.values())

def write_csv(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)

def figures(rows, d, rerun=()):
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(6.6, 4.2))
    for name, color in (("short (<10 min)", "#1b6ca8"), ("long (10-45 min)", "#c2571a")):
        g = [r for r in rows if group_of(r) == name]
        v = sorted(r["toSearchable"] for r in g if r["toSearchable"] is not None)
        if v: ax.step(v, [(i + 1) / len(g) for i in range(len(v))], where="post", label=f"{name}: searchable, {len(v)} of {len(g)} reels", color=color, lw=2)
        pv = sorted(r["toPlayable"] for r in g)
        ax.step(pv, [(i + 1) / len(pv) for i in range(len(pv))], where="post", label=f"{name}: playable, {len(pv)} of {len(pv)} reels", color=color, lw=1.4, ls="--")
    if rerun:
        v = sorted(r["toSearchable"] for r in rerun if r["toSearchable"] is not None)
        if v: ax.step(v, [(i + 1) / len(rerun) for i in range(len(v))], where="post", label=f"long, re-run after fix: searchable, {len(v)} of {len(rerun)} talks", color="#8a2f0b", lw=2.2, marker="o", ms=4)
    ax.set_xlabel("time from reel created (s)"); ax.set_ylabel("share of all reels in the group"); ax.set_ylim(0, 1.02); ax.grid(alpha=.3); ax.legend(frameon=False, fontsize=7, loc="lower right")
    ax.set_title("Time to playable (dashed) and searchable (solid), one reel at a time"); fig.tight_layout(); fig.savefig(os.path.join(d, "fig_cdf_time_to_searchable.png"), dpi=160); plt.close(fig)
    fig, ax = plt.subplots(figsize=(7.2, 4.2)); entries = []
    for name in ("short (<10 min)", "long (10-45 min)"):
        g = [r for r in rows if group_of(r) == name]
        ok = [r for r in g if r["toSearchable"] is not None]
        if ok: entries.append((f"{name}\nindexed: {len(ok)} of {len(g)}", ok))
        bad = [r for r in g if r["toSearchable"] is None]
        if bad: entries.append((f"{name}\nfailed: {len(bad)}\n(up to last stage)", bad))
    ok = [r for r in rerun if r["toSearchable"] is not None]
    if ok: entries.append((f"long, re-run after fix\nindexed: {len(ok)} of {len(rerun)}", ok))
    colors = ["#8ab6d6", "#1b6ca8", "#c9d6df", "#e0a458", "#b5651d", "#7a9e7e", "#4f7cac", "#444444"]
    bottoms = [0] * len(entries)
    for st, c in zip(STAGES, colors):
        vals = [sum((r["stages"].get(st) or 0) for r in g) / len(g) for _, g in entries]
        ax.bar([e[0] for e in entries], vals, bottom=bottoms, label=st.replace("_", " "), color=c); bottoms = [b + v for b, v in zip(bottoms, vals)]
    ax.set_ylabel("mean seconds per reel"); ax.legend(frameon=False, fontsize=7, loc="upper left"); ax.set_title("Where the time goes (mean per reel)"); ax.tick_params(axis="x", labelsize=7)
    fig.tight_layout(); fig.savefig(os.path.join(d, "fig_stage_times_stacked.png"), dpi=160); plt.close(fig)

if __name__ == "__main__":
    d = sys.argv[1]; rows = load(d)
    if not rows: sys.exit("no completed reels")
    write_csv(os.path.join(d, "table_freshness.csv"), table(rows)); write_csv(os.path.join(d, "table_stage_shares.csv"), shares(rows))
    extra = load_reruns([sys.argv[i + 1] for i, a in enumerate(sys.argv[:-1]) if a == "--rerun"])
    if extra:
        write_csv(os.path.join(d, "table_rerun.csv"), rerun_table(extra))
        summary = rerun_summary([r for r in extra if r["group"] == "long"], "long talks") + rerun_summary([r for r in extra if r["group"] != "long"], "5-9 min clips")
        if summary: write_csv(os.path.join(d, "table_rerun_summary.csv"), summary)
    if "--no-figures" not in sys.argv: figures(rows, d, latest([r for r in extra if r["group"] == "long"]))
    print(open(os.path.join(d, "table_freshness.csv")).read())
