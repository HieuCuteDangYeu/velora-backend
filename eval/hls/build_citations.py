#!/usr/bin/env python3
"""Pick 100 citations (50 short-lane, 50 long-lane) from saved answers and map each onto a freshness video.

Inputs are saved answers that are not in the repository (git-ignored .benchmarks/, the gen-ablation per-item archive);
the output, citations.json, is what the experiments read and it is committed with the run. Only numbers are kept: no
answer, question or quote text, so nothing held out can leak. A citation is a (reel, start time) pair the assistant
returned; the reel and start time are hashed into an id.

Short lane (reel of at most 180 s): the answers come from short reels; the absolute start time is kept (at most 95 s, so
it fits a 100 s clip). Long lane (over 180 s): the saved answers cite reels of 3 to 120 minutes whose duration is in
diverse-index-stats.json; the position is kept as a fraction of the reel and scaled onto the packaged video. The
citations then point at the freshness videos, which carry no questions of their own: each citation is assigned to a
video of its lane round-robin in hash order, so the video (not the citation) is the unit of every statistic.
"""
from __future__ import annotations

import argparse, glob, hashlib, json
from pathlib import Path

SEED = 20261216
SHORT_MAX_START = 95.0


def h(*parts) -> str:
    return hashlib.sha256(("|".join(map(str, parts)) + f"|{SEED}").encode()).hexdigest()


def short_candidates(items_dir: Path) -> list[dict]:
    seen = {}
    for f in sorted(glob.glob(str(items_dir / "*.json"))):
        r = json.loads(Path(f).read_text()).get("result") or {}
        for c in r.get("citations") or []:
            if isinstance(c.get("startTime"), (int, float)) and c.get("reelId") and 0 <= c["startTime"] <= SHORT_MAX_START:
                seen[(c["reelId"], round(c["startTime"], 1), round(c.get("endTime") or 0, 1))] = c
    return [{"key": k, "startSec": k[1], "endSec": k[2], "relPos": None, "srcDurationSec": None, "source": "gen_ablation"} for k in seen]


def long_candidates(bench: Path, stats: dict) -> list[dict]:
    dur = {r["reelId"]: r["durationSec"] for r in stats["rows"]}
    seen = {}
    for f in sorted(glob.glob(str(bench / "diverse-e2e-*.json"))):
        try:
            d = json.loads(Path(f).read_text())
        except ValueError:
            continue
        for it in d.get("items", []):
            for c in (it.get("reply") or {}).get("citations") or []:
                reel, st = c.get("reelId"), c.get("startTime")
                if reel in dur and dur[reel] > 180 and isinstance(st, (int, float)) and 0 <= st < dur[reel]:
                    seen[(reel, round(st, 1), round(c.get("endTime") or 0, 1))] = dur[reel]
    return [{"key": k, "startSec": k[1], "endSec": k[2], "relPos": k[1] / d, "srcDurationSec": d, "source": "diverse-e2e"} for k, d in seen.items()]


def pick(cands: list[dict], n: int, per_reel: int) -> list[dict]:
    out, count = [], {}
    for c in sorted(cands, key=lambda c: h(*c["key"])):
        if count.get(c["key"][0], 0) >= per_reel:
            continue
        count[c["key"][0]] = count.get(c["key"][0], 0) + 1
        out.append(c)
        if len(out) == n:
            break
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--gen-items", required=True, help="gen_ablation items/ folder (extracted from the per-item archive)")
    ap.add_argument("--bench", required=True, help=".benchmarks folder")
    ap.add_argument("--bucket", required=True, help="test bucket (uses src/videos.json for the video durations and lanes)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    stats = json.loads((Path(a.bench) / "diverse-index-stats.json").read_text())
    videos = {}
    for v in json.loads((Path(a.bucket) / "src" / "videos.json").read_text()):
        key = v["localFile"].removesuffix(".mp4")
        packaged = min(v["durationSeconds"], 600.08)  # package.py cuts long videos to their first 600 s
        videos[key] = {"video": key, "lane": "long" if packaged > 180 else "short", "group": v["group"], "packagedSeconds": round(packaged, 2), "hd": v["width"] >= 1280}
    short = pick(short_candidates(Path(a.gen_items)), 50, per_reel=4)
    long_ = pick(long_candidates(Path(a.bench), stats), 50, per_reel=3)
    assert len(short) == 50 and len(long_) == 50, (len(short), len(long_))
    chosen = []
    for lane, cands in (("short", short), ("long", long_)):
        vids = sorted((v for v in videos.values() if v["lane"] == lane), key=lambda v: h("assign", v["video"]))
        for i, c in enumerate(cands):
            v = vids[i % len(vids)]
            start = c["startSec"] if lane == "short" else round(c["relPos"] * v["packagedSeconds"], 2)
            start = min(start, round(v["packagedSeconds"] - 5, 2))
            chosen.append({"id": "c" + h(*c["key"])[:10], "lane": lane, "video": v["video"], "hd": v["hd"], "startSec": start, "srcStartSec": c["startSec"],
                           "srcDurationSec": c["srcDurationSec"], "relPos": None if c["relPos"] is None else round(c["relPos"], 4), "source": c["source"]})
    Path(a.out).write_text(json.dumps({"seed": SEED, "citations": chosen, "videos": list(videos.values())}, indent=1) + "\n")
    print(len(chosen), "citations;", {l: len({c["video"] for c in chosen if c["lane"] == l}) for l in ("short", "long")}, "videos")


if __name__ == "__main__":
    main()
