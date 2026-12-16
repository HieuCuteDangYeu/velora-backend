"""Per-session metrics from the saved logs of the HLS experiments, and the statistics over them.

Everything here reads the JSON lines the browser harness wrote (run_sessions.cjs) and never touches a browser or a
network, so the analysis can be re-run from the saved logs alone. Times are milliseconds since the tap (the moment the
player is created) unless the name says otherwise.

Definitions (the paper text uses the same words):
  seek offset       media time of the first frame shown after the seek minus the cited start, in seconds. An exact seek
                    (what the app does) lands on the frame at the cited time, so the offset is in (-1 frame, +1 frame);
                    a seek to the segment start shows a frame up to one segment length earlier (negative).
  time to the cited frame     from the seek call to the first frame shown at the target.
  tap to the cited frame      from the tap (player creation) to that frame: adds the playlist round trips and the wait
                    before the seek is issued.
  bytes per seek    bytes of the requests that the seek caused (started at or after the seek call) and that finished
                    before the cited frame was shown.
  stall             playback that stopped after the first frame for lack of data (a `waiting` event outside a seek,
                    until the next `playing`); rebuffer ratio = stalled time / (window - startup delay).
"""
from __future__ import annotations

import gzip
import json
import math
import sys
from pathlib import Path
from typing import Iterable, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stats"))
from velora_stats import _quantile, cluster_bootstrap_stat, holm_correction  # noqa: E402
from velora_stats_ext import cluster_means, cluster_sign_flip_test  # noqa: E402

BOOT_SEED = 20261216
RESAMPLES = 2_000


def read_sessions(path: Path) -> list[dict]:
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rt") as f:
        return [json.loads(line) for line in f if line.strip()]


def percentile(xs: Sequence[float], q: float) -> float:
    """Linear-interpolation percentile, q in [0, 1] (the numpy default)."""
    return _quantile(sorted(xs), q)


# --- one session -------------------------------------------------------------------------------------------------

def _frag_level_for(events: list[dict], media_time: float) -> int | None:
    level = None
    for e in events:
        if e["type"] == "hls.fragLoaded" and e["start"] <= media_time < e["start"] + e["dur"]:
            level = e["level"]
    return level


def seek_metrics(s: dict) -> dict:
    pg = s.get("page") or {}
    if pg.get("firstFrameAt") is None or pg.get("seekIssuedAt") is None:
        return {"ok": False}
    cited = s["spec"]["seek"]["target"]
    t_issue, t_frame = pg["seekIssuedAt"], pg["firstFrameAt"]
    done = [r for r in s["net"] if r["tEnd"] is not None and r["tEnd"] <= t_frame + 1]
    after = [r for r in done if r["t0"] >= t_issue]
    return {"ok": True, "tapToFrameMs": t_frame, "seekToFrameMs": t_frame - t_issue, "seekIssuedMs": t_issue,
            "seekOffsetSec": pg["firstFrameMedia"] - cited, "bytesPerSeek": sum(r["bytes"] for r in after),
            "bytesSinceTap": sum(r["bytes"] for r in done), "requestsPerSeek": len(after),
            "level": _frag_level_for(pg["events"], cited)}


def start_metrics(s: dict) -> dict:
    pg = s.get("page") or {}
    first = next((e for e in pg.get("events", []) if e["type"] == "firstFrame"), None)
    if first is None:
        return {"ok": False}
    done = [r for r in s["net"] if r["tEnd"] is not None and r["tEnd"] <= first["t"] + 1]
    return {"ok": True, "startupMs": first["t"], "bytesToFirstFrame": sum(r["bytes"] for r in done)}


def stalls(events: Iterable[dict], *, has_seek: bool) -> list[tuple[float, float]]:
    """Stall intervals after the first frame of interest, leaving out the waiting that a seek itself causes."""
    start_type = "firstFrameAtTarget" if has_seek else "firstFrame"
    started = seeking = False
    cur = None
    out = []
    for e in sorted(events, key=lambda e: e["t"]):
        t, ty = e["t"], e["type"]
        if ty == start_type:
            started = True
        elif ty in ("seekIssued", "video.seeking"):
            seeking = True
        elif ty == "video.seeked":
            seeking = False
        elif ty == "video.waiting" and started and not seeking and cur is None:
            cur = t
        elif ty == "video.playing" and cur is not None:
            out.append((cur, t))
            cur = None
        elif ty == "finish" and cur is not None:
            out.append((cur, t))
            cur = None
    return out


def abr_metrics(s: dict, window_ms: float = 60_000) -> dict:
    pg = s.get("page") or {}
    ev = pg.get("events", [])
    has_seek = bool(s["spec"].get("seek"))
    first = next((e for e in ev if e["type"] == ("firstFrameAtTarget" if has_seek else "firstFrame")), None)
    if first is None:
        return {"ok": False}
    startup = first["t"]
    st = [(a, min(b, window_ms)) for a, b in stalls(ev, has_seek=has_seek) if a < window_ms]
    stalled = sum(b - a for a, b in st)
    start_media = s["spec"]["seek"]["target"] if has_seek else 0.0
    end_media = max((x["ct"] for x in pg.get("samples", [])), default=start_media)
    last = {}
    for e in ev:
        if e["type"] == "hls.fragLoaded":
            last[e["sn"]] = e
    bitrates = [lv["bitrate"] for lv in pg.get("levels", [])]
    seq, weights, total = [], 0.0, 0.0
    for sn in sorted(last):
        f = last[sn]
        overlap = min(f["start"] + f["dur"], end_media) - max(f["start"], start_media)
        if overlap > 1e-9:
            seq.append(f["level"])
            weights += overlap * bitrates[f["level"]]
            total += overlap
    return {"ok": True, "startupMs": startup, "stallCount": len(st), "stallMs": stalled, "rebufferRatio": stalled / max(1.0, window_ms - startup),
            "meanBitrateKbps": weights / total / 1000 if total else None, "switches": sum(1 for a, b in zip(seq, seq[1:]) if a != b),
            "playedSec": total, "bytes": sum(r["bytes"] for r in s["net"] if r["tEnd"] is not None and r["tEnd"] <= window_ms)}


# --- statistics over videos --------------------------------------------------------------------------------------

def mean(xs: Sequence[float]) -> float:
    return math.fsum(xs) / len(xs)


def pooled_stat(rows: Sequence[float], stat: str) -> float:
    if stat == "median":
        return percentile(rows, 0.5)
    if stat == "p95":
        return percentile(rows, 0.95)
    if stat == "max":
        return max(rows)
    if stat == "mean":
        return mean(rows)
    raise ValueError(stat)


def summarize(values: Sequence[float], videos: Sequence[object], *, resamples: int = RESAMPLES, seed: int = BOOT_SEED) -> dict:
    """Median, p95, max and mean of the pooled values, with a bootstrap CI that resamples whole videos."""
    out = {"n": len(values), "videos": len(set(videos))}
    for stat in ("median", "p95", "mean"):
        b = cluster_bootstrap_stat(list(values), list(videos), lambda rows, st=stat: pooled_stat(rows, st), resamples=resamples, seed=seed)
        out[stat] = b["estimate"]
        out[stat + "_lo"], out[stat + "_hi"] = b["lo"], b["hi"]
    out["max"] = max(values)
    return out


def paired_by_video(a: dict[object, float], b: dict[object, float], videos_of: dict[object, object]) -> dict:
    """a - b over the keys both have (a key is a citation or a video); the test flips whole videos."""
    keys = sorted(set(a) & set(b), key=str)
    diffs = [a[k] - b[k] for k in keys]
    clusters = [videos_of[k] for k in keys]
    t = cluster_sign_flip_test(diffs, clusters, resamples=10_000, seed=BOOT_SEED)
    ci = cluster_bootstrap_stat(diffs, clusters, mean, resamples=RESAMPLES, seed=BOOT_SEED)
    per_video = cluster_means(diffs, clusters)
    return {"n": len(diffs), "videos": t["clusters"], "mean_diff": t["mean_diff"], "lo": ci["lo"], "hi": ci["hi"], "p": t["p"], "exact": t["exact"],
            "min_p": t["min_p"], "videos_lower": sum(1 for v in per_video.values() if v < 0), "videos_higher": sum(1 for v in per_video.values() if v > 0)}


def holm(tests: list[dict], key: str = "p") -> list[dict]:
    adj = holm_correction([t[key] for t in tests])["adjusted"]
    return [{**t, "p_holm": p} for t, p in zip(tests, adj)]
