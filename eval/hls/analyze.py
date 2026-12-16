#!/usr/bin/env python3
"""Re-run the whole analysis of a Goal 11 run from its saved logs. No browser, no network, no media needed.

    python3 -B eval/hls/analyze.py eval/results/hls/<timestamp>
    python3 -B eval/hls/analyze.py eval/results/hls/<timestamp> --check     # recompute and compare with the files on disk

Reads   sessions-seek|start|abr.jsonl.gz, packaging.jsonl, citations.json, validation/*.jsonl (if present)
Writes  seek_summary.csv  start_summary.csv  packaging_summary.csv  segment_tests.csv  abr_summary.csv  abr_tests.csv
        validation.csv  summary.json
Statistics: every interval is a percentile bootstrap that resamples whole videos (eval/stats cluster_bootstrap_stat);
every paired test flips whole videos (cluster_sign_flip_test) and is Holm-adjusted inside its family.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import hls_metrics as M  # noqa: E402

LANE_SEG = {"short": 2, "long": 4}
PROFILES = ["c1.5", "c3", "c8", "step"]
VARIANTS = ["first", "low"]  # start policy of the player: first-listed (hls.js default, AVPlayer-like) or lowest (ExoPlayer-like)
SEGS = [1, 2, 4, 6]
SEEK_METRICS = ["seekToFrameMs", "tapToFrameMs", "bytesPerSeek", "seekOffsetAbsSec"]
ABR_METRICS = ["startupMs", "stallCount", "rebufferRatio", "meanBitrateKbps", "switches"]


def write_csv(path: Path, rows: list[dict]) -> None:
    keys: list[str] = []
    for r in rows:
        for k in r:
            if k not in keys:
                keys.append(k)
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        for r in rows:
            w.writerow({k: ("" if r.get(k) is None else (f"{r[k]:.6g}" if isinstance(r.get(k), float) else r.get(k))) for k in keys})


def lane_of(video: str) -> str:
    return "short" if video.startswith("shortLane-") else "long"


# --- seeking (steps 2 and 3) -------------------------------------------------------------------------------------

def seek_cells(sessions: list[dict]) -> tuple[dict, dict]:
    """(citation, seg, profile, mode) -> per-metric mean over the repeats that worked; and the failure counts."""
    acc: dict[tuple, list[dict]] = defaultdict(list)
    fails: dict[tuple, int] = defaultdict(int)
    for s in sessions:
        key = (s["citation"], s["seg"], s["profile"], s["mode"], s["variant"])
        m = M.seek_metrics(s) if "page" in s else {"ok": False}
        if m["ok"]:
            m["seekOffsetAbsSec"] = abs(m["seekOffsetSec"])
            acc[key].append(m)
        else:
            fails[key] += 1
    cells = {k: {m: M.mean([r[m] for r in rs]) for m in SEEK_METRICS + ["seekOffsetSec"]} | {"n": len(rs)} for k, rs in acc.items()}
    return cells, fails


def in_scope(cid: str, scope: str, lane_of_cit: dict, nonzero: set) -> bool:
    """scope: all, short, long, or nonzero (every lane, citations that start after 0 s; 19 of the 50 short-lane citations start at 0 s)."""
    return scope == "all" or (scope == "nonzero" and cid in nonzero) or lane_of_cit[cid] == scope


def seek_summary(cells: dict, fails: dict, video_of: dict, lane_of_cit: dict, nonzero: set) -> list[dict]:
    rows = []
    for variant in VARIANTS:
        for lane in ("short", "long", "all", "nonzero"):
            for seg in SEGS:
                for prof in PROFILES:
                    for mode in ("exact", "segstart"):
                        keys = [k for k in cells if k[1:] == (seg, prof, mode, variant) and in_scope(k[0], lane, lane_of_cit, nonzero)]
                        if not keys:
                            continue
                        nfail = sum(v for k, v in fails.items() if k[1:] == (seg, prof, mode, variant) and in_scope(k[0], lane, lane_of_cit, nonzero))
                        for metric in SEEK_METRICS:
                            vals = [cells[k][metric] for k in keys]
                            rows.append({"variant": variant, "lane": lane, "segmentSeconds": seg, "profile": prof, "mode": mode, "metric": metric, "citations": len(vals), "failedSessions": nfail,
                                         **M.summarize(vals, [video_of[k[0]] for k in keys])})
    return rows


def segment_tests(cells: dict, video_of: dict, lane_of_cit: dict, nonzero: set) -> list[dict]:
    """1 s vs 2 s and 2 s vs 4 s: same citation, same profile, same mode; a - b with a the shorter segment."""
    out = []
    for variant in VARIANTS:
        for scope in ("all", "short", "long", "nonzero"):
            for metric, mode in (("seekToFrameMs", "exact"), ("tapToFrameMs", "exact"), ("bytesPerSeek", "exact"), ("seekOffsetAbsSec", "segstart"), ("seekToFrameMs", "segstart")):
                fam = []
                for a_seg, b_seg in ((1, 2), (2, 4)):
                    for prof in PROFILES:
                        a = {k[0]: v[metric] for k, v in cells.items() if k[1:] == (a_seg, prof, mode, variant) and in_scope(k[0], scope, lane_of_cit, nonzero)}
                        b = {k[0]: v[metric] for k, v in cells.items() if k[1:] == (b_seg, prof, mode, variant) and in_scope(k[0], scope, lane_of_cit, nonzero)}
                        if not (set(a) & set(b)):
                            continue
                        fam.append({"variant": variant, "scope": scope, "metric": metric, "mode": mode, "comparison": f"{a_seg}s vs {b_seg}s", "profile": prof, **M.paired_by_video(a, b, video_of)})
                out += M.holm(fam)
    return out


# --- start-up and packaging --------------------------------------------------------------------------------------

def start_cells(sessions: list[dict]) -> dict:
    acc: dict[tuple, list[float]] = defaultdict(list)
    for s in sessions:
        m = M.start_metrics(s) if "page" in s else {"ok": False}
        if m["ok"]:
            acc[(s["video"], s["seg"], s["profile"], s["variant"])].append(m["startupMs"])
    return {k: M.mean(v) for k, v in acc.items()}


def start_summary(cells: dict) -> list[dict]:
    rows = []
    for variant in VARIANTS:
        for lane in ("short", "long", "all"):
            for seg in SEGS:
                for prof in PROFILES:
                    keys = [k for k in cells if k[1:] == (seg, prof, variant) and (lane == "all" or lane_of(k[0]) == lane)]
                    if keys:
                        rows.append({"variant": variant, "lane": lane, "segmentSeconds": seg, "profile": prof, "metric": "startupMs", "videos": len(keys), **M.summarize([cells[k] for k in keys], [k[0] for k in keys])})
    return rows


def packaging_per_video(pk: list[dict]) -> dict:
    out = {}
    for r in pk:
        minutes = r["packagedSeconds"] / 60
        out[(r["video"], r["segmentSeconds"])] = {"filesPerMin": r["files"] / minutes, "playlistKBPerMin": r["playlistBytes"] / 1024 / minutes, "segmentMBPerMin": r["segmentBytes"] / 1e6 / minutes,
                                                  "packagingCpuSPerMin": r["packagingCpuS"] / minutes, "packagingWallSPerMin": r["packagingWallS"] / minutes, "renditions": r["renditions"]}
    return out


def packaging_summary(per: dict) -> list[dict]:
    rows = []
    for lane in ("short", "long", "all"):
        for seg in SEGS:
            keys = [k for k in per if k[1] == seg and (lane == "all" or lane_of(k[0]) == lane)]
            for metric in ("filesPerMin", "playlistKBPerMin", "segmentMBPerMin", "packagingCpuSPerMin", "packagingWallSPerMin"):
                if keys:
                    s = M.summarize([per[k][metric] for k in keys], [k[0] for k in keys])
                    rows.append({"lane": lane, "segmentSeconds": seg, "metric": metric, "videos": len(keys), "mean": s["mean"], "mean_lo": s["mean_lo"], "mean_hi": s["mean_hi"], "median": s["median"]})
    return rows


def packaging_tests(per: dict, start: dict) -> list[dict]:
    fam = []
    for metric in ("filesPerMin", "playlistKBPerMin", "segmentMBPerMin", "packagingCpuSPerMin"):
        for a_seg, b_seg in ((1, 2), (2, 4)):
            a = {k[0]: v[metric] for k, v in per.items() if k[1] == a_seg}
            b = {k[0]: v[metric] for k, v in per.items() if k[1] == b_seg}
            if set(a) & set(b):
                fam.append({"scope": "all", "metric": metric, "mode": "package", "comparison": f"{a_seg}s vs {b_seg}s", "profile": "", **M.paired_by_video(a, b, {v: v for v in a})})
    fam = M.holm(fam) if fam else []
    out = fam
    for variant in VARIANTS:
        sf = []
        for a_seg, b_seg in ((1, 2), (2, 4)):
            for prof in PROFILES:
                a = {k[0]: v for k, v in start.items() if k[1:] == (a_seg, prof, variant)}
                b = {k[0]: v for k, v in start.items() if k[1:] == (b_seg, prof, variant)}
                if set(a) & set(b):
                    sf.append({"variant": variant, "scope": "all", "metric": "startupMs", "mode": "start", "comparison": f"{a_seg}s vs {b_seg}s", "profile": prof, **M.paired_by_video(a, b, {v: v for v in a})})
        out += M.holm(sf) if sf else []
    return out


# --- ABR (step 4) ------------------------------------------------------------------------------------------------

def abr_cells(sessions: list[dict]) -> tuple[dict, dict]:
    cells, fails = {}, defaultdict(int)
    for s in sessions:
        key = (s["video"], s["profile"], s["from"], s["level"], s.get("buffer") or "default")
        m = M.abr_metrics(s) if "page" in s else {"ok": False}
        if m["ok"]:
            cells[key] = m
        else:
            fails[key] += 1
    return cells, fails


def abr_summary(cells: dict, fails: dict) -> list[dict]:
    rows = []
    for buf in ("default", "app12"):
      for lane in ("short", "long"):
        for frm in ("start", "citation"):
            for prof in PROFILES:
                for lvl in ("auto", "auto_low", "lowest", "highest"):
                    keys = [k for k in cells if k[1:] == (prof, frm, lvl, buf) and lane_of(k[0]) == lane]
                    if not keys:
                        continue
                    row = {"buffer": buf, "lane": lane, "from": frm, "profile": prof, "config": lvl, "videos": len(keys), "failedSessions": sum(v for k, v in fails.items() if k[1:] == (prof, frm, lvl, buf) and lane_of(k[0]) == lane)}
                    for metric in ABR_METRICS:
                        vals = [cells[k][metric] for k in keys]
                        s = M.summarize(vals, [k[0] for k in keys])
                        row[metric], row[metric + "_lo"], row[metric + "_hi"] = s["mean"], s["mean_lo"], s["mean_hi"]
                    row["stallVideos"] = sum(1 for k in keys if cells[k]["stallCount"] > 0)
                    rows.append(row)
    return rows


def abr_tests(cells: dict) -> list[dict]:
    out = []
    for buf in ("default", "app12"):
      for lane in ("short", "long", "all"):  # "all": the 20 HD videos of both lanes (the comparison is within a video, so pooling lanes is fine)
        for metric in ABR_METRICS:
            for frm in ("start", "citation"):
                for prof in PROFILES:
                    fam = []
                    for other in ("lowest", "highest", "auto_low"):
                        a = {k[0]: v[metric] for k, v in cells.items() if k[1:] == (prof, frm, "auto", buf) and (lane == "all" or lane_of(k[0]) == lane) and v[metric] is not None}
                        b = {k[0]: v[metric] for k, v in cells.items() if k[1:] == (prof, frm, other, buf) and (lane == "all" or lane_of(k[0]) == lane) and v[metric] is not None}
                        if set(a) & set(b):
                            fam.append({"buffer": buf, "lane": lane, "metric": metric, "from": frm, "profile": prof, "comparison": f"auto vs {other}", **M.paired_by_video(a, b, {v: v for v in a})})
                    out += M.holm(fam) if fam else []
    return out


# --- validation on a real player ---------------------------------------------------------------------------------

VALIDATION_ARMS = {"exoplayer": "exoplayer.jsonl", "hlsjs_cdp": "chrome_cdp.jsonl", "hlsjs_shaper": "chrome_shaper.jsonl", "hlsjs_shaper_low": "chrome_shaper_low.jsonl"}


def validation_cells(vdir: Path) -> tuple[dict, dict]:
    """(citation, seg) -> {arm: mean tap-to-frame ms}, and the video of each citation. Failed taps (no frame) are left out."""
    video: dict[str, str] = {}
    vals: dict[tuple, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
    for arm, name in VALIDATION_ARMS.items():
        f = vdir / name
        if not f.exists():
            continue
        for line in f.read_text().splitlines():
            r = json.loads(line)
            if r.get("tapToFrameMs") is None:
                continue
            video[r["citation"]] = r["video"]
            vals[(r["citation"], r["seg"])][arm].append(r["tapToFrameMs"])
    return {k: {arm: M.mean(v) for arm, v in d.items()} for k, d in vals.items()}, video


def validation_rows(vdir: Path) -> list[dict]:
    cells, video = validation_cells(vdir)
    return [{"citation": c, "video": video[c], "segmentSeconds": seg, **{f"{arm}_tapToFrameMs": v for arm, v in sorted(d.items())}} for (c, seg), d in sorted(cells.items())]


def validation_gap(vdir: Path) -> list[dict]:
    """Each hls.js arm against the real player (ExoPlayer on the emulator): medians, and the paired difference arm - ExoPlayer by video."""
    cells, video = validation_cells(vdir)
    rows = []
    for seg in ["all"] + SEGS:
        for arm in [a for a in VALIDATION_ARMS if a != "exoplayer"]:
            keys = [k for k, d in cells.items() if "exoplayer" in d and arm in d and (seg == "all" or k[1] == seg)]
            if not keys:
                continue
            exo = {k: cells[k]["exoplayer"] for k in keys}
            oth = {k: cells[k][arm] for k in keys}
            t = M.paired_by_video(oth, exo, {k: video[k[0]] for k in keys})
            rows.append({"segmentSeconds": seg, "arm": arm, "n": len(keys), "videos": t["videos"], "exoplayer_median": M.percentile(list(exo.values()), 0.5), "arm_median": M.percentile(list(oth.values()), 0.5),
                         "median_ratio": M.percentile([oth[k] / exo[k] for k in keys], 0.5), "mean_diff": t["mean_diff"], "lo": t["lo"], "hi": t["hi"], "p": t["p"],
                         "arm_slower_videos": t["videos_higher"], "arm_faster_videos": t["videos_lower"]})
    return rows


def validation_segments(vdir: Path) -> list[dict]:
    """The segment-length effect on the real player and on each hls.js arm, on the validation citations only (3 Mbps, 100 ms): shorter minus longer, paired by video."""
    cells, video = validation_cells(vdir)
    rows = []
    for arm in VALIDATION_ARMS:
        fam = []
        for a_seg, b_seg in ((1, 2), (2, 4), (4, 6)):
            a = {k[0]: v[arm] for k, v in cells.items() if k[1] == a_seg and arm in v}
            b = {k[0]: v[arm] for k, v in cells.items() if k[1] == b_seg and arm in v}
            if set(a) & set(b):
                fam.append({"arm": arm, "comparison": f"{a_seg}s vs {b_seg}s", **M.paired_by_video(a, b, {c: video[c] for c in a})})
        rows += M.holm(fam) if fam else []
    return rows


def retime_summary(idle: list[dict], busy: list[dict]) -> list[dict]:
    """Packaging cost of the same videos measured on an otherwise idle machine (one ffmpeg at a time) and in the main packaging run (two workers, other jobs running)."""
    per_idle, per_busy = packaging_per_video(idle), packaging_per_video(busy)
    rows = []
    for seg in SEGS:
        keys = sorted(k for k in per_idle if k[1] == seg and k in per_busy)
        if not keys:
            continue
        for metric in ("packagingCpuSPerMin", "packagingWallSPerMin"):
            for tag, per in (("idle", per_idle), ("main run", per_busy)):
                s = M.summarize([per[k][metric] for k in keys], [k[0] for k in keys])
                rows.append({"segmentSeconds": seg, "metric": metric, "measured": tag, "videos": len(keys), "mean": s["mean"], "mean_lo": s["mean_lo"], "mean_hi": s["mean_hi"], "median": s["median"]})
    return rows


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    run = Path(a.run)
    out_dir = run
    cit = json.loads((run / "citations.json").read_text())
    video_of = {c["id"]: c["video"] for c in cit["citations"]}
    lane_of_cit = {c["id"]: c["lane"] for c in cit["citations"]}
    nonzero = {c["id"] for c in cit["citations"] if c["startSec"] > 0}
    pk = [json.loads(x) for x in (run / "packaging.jsonl").read_text().splitlines()]
    results: dict[str, list[dict]] = {}
    summary: dict = {}
    sf = run / "sessions-seek.jsonl.gz"
    if sf.exists():
        sessions = M.read_sessions(sf)
        cells, fails = seek_cells(sessions)
        results["seek_summary.csv"] = seek_summary(cells, fails, video_of, lane_of_cit, nonzero)
        results["segment_tests.csv"] = segment_tests(cells, video_of, lane_of_cit, nonzero)
        summary["seek"] = {"sessions": len(sessions), "failedSessions": sum(fails.values()), "cells": len(cells)}
    tf = run / "sessions-start.jsonl.gz"
    st = {}
    if tf.exists():
        ss = M.read_sessions(tf)
        st = start_cells(ss)
        results["start_summary.csv"] = start_summary(st)
        summary["start"] = {"sessions": len(ss)}
    per = packaging_per_video(pk)
    results["packaging_summary.csv"] = packaging_summary(per)
    results["segment_tests.csv"] = results.get("segment_tests.csv", []) + packaging_tests(per, st)
    if (run / "packaging_retime.jsonl").exists():
        results["packaging_retime.csv"] = retime_summary([json.loads(x) for x in (run / "packaging_retime.jsonl").read_text().splitlines()], pk)
    af = run / "sessions-abr.jsonl.gz"
    if af.exists():
        ab = M.read_sessions(af)
        ac, afail = abr_cells(ab)
        results["abr_summary.csv"] = abr_summary(ac, afail)
        results["abr_tests.csv"] = abr_tests(ac)
        summary["abr"] = {"sessions": len(ab), "failedSessions": sum(afail.values())}
    vd = run / "validation"
    if vd.exists():
        results["validation.csv"] = validation_rows(vd)
        results["validation_gap.csv"] = validation_gap(vd)
        results["validation_segments.csv"] = validation_segments(vd)
    if a.check:
        bad = []
        for name, rows in results.items():
            tmp = run / (name + ".check")
            write_csv(tmp, rows)
            if not (run / name).exists() or tmp.read_bytes() != (run / name).read_bytes():
                bad.append(name)
            tmp.unlink()
        if bad:
            raise SystemExit("analysis differs from the committed files: " + ", ".join(bad))
        print("analysis reproduces the committed csv files")
        return
    for name, rows in results.items():
        write_csv(out_dir / name, rows)
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    print({k: len(v) for k, v in results.items()})


if __name__ == "__main__":
    main()
