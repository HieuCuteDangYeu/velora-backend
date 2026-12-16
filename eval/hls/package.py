#!/usr/bin/env python3
"""Package the test copies of the freshness videos into HLS with the production encoder arguments.

Each (video, segment length) is packaged alone, one after the other, so wall and CPU time are the cost of that
packaging. The ladder, x264 preset, GOP rule and playlist flags come from prod_profile.cjs, which loads the
production TypeScript; only segmentSeconds is overridden. Long videos (over 600 s) are cut to their first 600 s first
(a stream copy, as an upload would be), to keep the whole experiment in a few hours.

    python3 -B eval/hls/package.py --bucket ~/hls-test-bucket --segments 2 4 1 6
"""
from __future__ import annotations

import argparse, json, os, re, resource, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXCERPT_SECONDS = 600
LONG_LANE_ABOVE_S = 180  # MEDIA_SHORT_MAX_DURATION_SECONDS


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def probe(path: Path) -> dict:
    out = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)]).stdout
    d = json.loads(out)
    v = next(s for s in d["streams"] if s["codec_type"] == "video")
    num, den = (int(x) for x in v["avg_frame_rate"].split("/"))
    return {"width": v["width"], "height": v["height"], "fps": num / den, "hasAudio": any(s["codec_type"] == "audio" for s in d["streams"]),
            "durationSeconds": float(d["format"]["duration"])}


def lane_of(duration_s: float) -> str:
    return "long" if duration_s > LONG_LANE_ABOVE_S else "short"


def playlist_stats(out: Path) -> dict:
    files = [p for p in out.rglob("*") if p.is_file()]
    playlists = [p for p in files if p.suffix == ".m3u8"]
    segs = [p for p in files if p.suffix == ".ts"]
    durs = []
    for p in playlists:
        if p.name == "stream.m3u8":
            durs += [float(x) for x in re.findall(r"#EXTINF:([0-9.]+)", p.read_text())]
    return {"files": len(files), "segmentFiles": len(segs), "playlistFiles": len(playlists), "playlistBytes": sum(p.stat().st_size for p in playlists),
            "segmentBytes": sum(p.stat().st_size for p in segs), "renditions": len({p.parent.name for p in playlists if p.name == "stream.m3u8"}),
            "segmentSecondsMax": max(durs) if durs else None, "segmentSecondsMean": sum(durs) / len(durs) if durs else None}


def package_one(src: Path, out: Path, meta: dict, seg: int) -> dict:
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    r = run(["node", str(HERE / "prod_profile.cjs"), json.dumps(meta), str(seg)])
    if r.returncode:
        raise SystemExit(r.stderr)
    spec = json.loads(r.stdout)
    for i in range(len(spec["profile"]["variants"])):
        (out / str(i)).mkdir()
    args = [a.replace("IN.mp4", str(src)).replace("OUT", str(out)) if a in ("IN.mp4", "OUT") or a.startswith("OUT/") else a for a in spec["args"]]
    args = [a.replace("OUT/", str(out) + "/") if a.startswith("OUT/") else a for a in args]
    before_children = resource.getrusage(resource.RUSAGE_CHILDREN)
    load_before = os.getloadavg()[0]
    t0 = time.monotonic()
    p = run(["ffmpeg"] + args)
    wall = time.monotonic() - t0
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    if p.returncode:
        raise SystemExit(f"ffmpeg failed for {src}: {p.stderr[-600:]}")
    run(["node", str(HERE / "prod_profile.cjs"), "order-master", str(out / "master.m3u8")])
    return {"packagingWallS": round(wall, 2), "packagingCpuS": round((after.ru_utime - before_children.ru_utime) + (after.ru_stime - before_children.ru_stime), 2),
            "loadavgBefore": round(load_before, 2), "variants": [{k: v[k] for k in ("name", "width", "height", "bitrateKbps")} for v in spec["profile"]["variants"]],
            "gop": spec["profile"]["outputFps"] * seg, "outputFps": spec["profile"]["outputFps"], **playlist_stats(out)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bucket", default=str(Path.home() / "hls-test-bucket"))
    ap.add_argument("--segments", type=int, nargs="+", default=[2, 4, 1, 6])
    ap.add_argument("--only", nargs="*", help="video keys to package (default: all 30)")
    a = ap.parse_args()
    bucket = Path(a.bucket)
    videos = json.loads((bucket / "src" / "videos.json").read_text())
    cut = bucket / "src-cut"
    cut.mkdir(exist_ok=True)
    log = bucket / "hls" / "packaging.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    done = {(r["video"], r["segmentSeconds"]) for r in map(json.loads, log.read_text().splitlines())} if log.exists() else set()
    for seg in a.segments:
        for v in videos:
            key = v["localFile"].removesuffix(".mp4")
            if a.only and key not in a.only or (key, seg) in done:
                continue
            src = bucket / "src" / v["localFile"]
            info = probe(src)
            if info["durationSeconds"] > EXCERPT_SECONDS + 1:
                cutf = cut / v["localFile"]
                if not cutf.exists():
                    p = run(["ffmpeg", "-hide_banner", "-nostdin", "-y", "-i", str(src), "-t", str(EXCERPT_SECONDS), "-c", "copy", str(cutf)])
                    if p.returncode:
                        raise SystemExit(p.stderr[-500:])
                src, info = cutf, probe(cutf)
            meta = {"width": info["width"], "height": info["height"], "fps": info["fps"], "hasAudio": info["hasAudio"], "durationMs": round(info["durationSeconds"] * 1000)}
            row = {"video": key, "group": v["group"], "lane": lane_of(info["durationSeconds"]), "segmentSeconds": seg, "sourceSeconds": round(v["durationSeconds"], 2),
                   "packagedSeconds": round(info["durationSeconds"], 2), "sourceWidth": info["width"], "sourceHeight": info["height"], "sourceFps": info["fps"],
                   **package_one(src, bucket / "hls" / f"seg{seg}" / key, meta, seg)}
            with log.open("a") as f:
                f.write(json.dumps(row) + "\n")
            print(f"seg{seg} {key} {row['packagingWallS']}s cpu {row['packagingCpuS']}s files {row['files']}", flush=True)


if __name__ == "__main__":
    main()
