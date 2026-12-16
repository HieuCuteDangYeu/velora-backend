#!/usr/bin/env python3
"""Write manifest.json for a Goal 11 run: the code commit, tool and player versions, ladder, network profiles and seeds.

    python3 -B eval/hls/make_manifest.py <run dir> [--android-info <file>] [--note "..."]
"""
from __future__ import annotations

import argparse, hashlib, json, os, platform, re, subprocess, sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import hls_metrics as M  # noqa: E402


def sh(*cmd: str, cwd: Path | None = None) -> str:
    r = subprocess.run(cmd, capture_output=True, text=True, cwd=cwd)
    return (r.stdout + r.stderr).strip()


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("--android-info")
    ap.add_argument("--note", default="")
    ap.add_argument("--bucket", default=str(Path.home() / "hls-test-bucket"))
    a = ap.parse_args()
    run = Path(a.run)
    prof = json.loads((HERE / "profiles.json").read_text())
    hd = json.loads(sh("node", str(HERE / "prod_profile.cjs"), json.dumps({"width": 1920, "height": 1080, "fps": 25, "hasAudio": True, "durationMs": 100_000})))["profile"]
    sd = json.loads(sh("node", str(HERE / "prod_profile.cjs"), json.dumps({"width": 720, "height": 576, "fps": 25, "hasAudio": True, "durationMs": 2_000_000})))["profile"]
    seg0 = Path(a.bucket) / "hls" / "seg2" / "shortLane-06928e7a" / "0" / "segment_000000.ts"
    x264 = re.search(rb"x264 - core (\d+) (r\d+) ([0-9a-f]+)", seg0.read_bytes()) if seg0.exists() else None  # the encoder writes its version into the stream
    pk = [json.loads(x) for x in (run / "packaging.jsonl").read_text().splitlines()]
    master = Path(a.bucket) / "hls" / "seg2" / "shortLane-06928e7a" / "master.m3u8"
    adv = [int(x) for x in re.findall(r"BANDWIDTH=(\d+)", master.read_text())] if master.exists() else (json.loads((run / "manifest.json").read_text())["ladder"]["advertisedBandwidthBps"] if (run / "manifest.json").exists() else None)
    files = {n: sha(run / n) for n in ("citations.json", "packaging.jsonl", "profiles.json") if (run / n).exists()}
    files |= {p.name: sha(p) for p in sorted(run.glob("sessions-*.jsonl.gz"))}
    files |= {n: sha(run / n) for n in ("packaging_retime.jsonl", "android-info.json", "repeatability.json") if (run / n).exists()}
    files |= {f"validation/{p.name}": sha(p) for p in sorted((run / "validation").glob("*.jsonl"))}
    manifest = {
        "run": "hls", "created": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "note": a.note,
        "commit": sh("git", "rev-parse", "HEAD", cwd=ROOT), "branch": sh("git", "rev-parse", "--abbrev-ref", "HEAD", cwd=ROOT),
        "dirtyAtWrite": bool(sh("git", "status", "--porcelain", "--", "eval/hls", cwd=ROOT)),
        "productionEncoderSources": {p: sha(ROOT / p) for p in ("apps/media-processing-service/src/application/use-cases/select-reel-encoding-profile.use-case.ts",
                                                              "apps/media-processing-service/src/infrastructure/services/ffmpeg-arguments.ts",
                                                              "apps/media-processing-service/src/infrastructure/services/hls-master-playlist.ts")},
        "tools": {"ffmpeg": sh("ffmpeg", "-version").splitlines()[0], "x264": " ".join(["x264 core"] + [g.decode() for g in x264.groups()]) if x264 else (json.loads((run / "manifest.json").read_text())["tools"]["x264"] if (run / "manifest.json").exists() else None), "node": sh("node", "-v"),
                  "python": platform.python_version(), "chrome": sh("google-chrome", "--version"),
                  "hlsjs": json.loads((HERE / "node_modules/hls.js/package.json").read_text())["version"],
                  "playwrightCore": json.loads((HERE / "node_modules/playwright-core/package.json").read_text())["version"]},
        "players": {"proxy": "hls.js in headless Google Chrome, default hls.js configuration (ABR on, 30 s forward buffer), master playlist as production writes it (highest rendition first)",
                    "real": "androidx.media3 ExoPlayer 1.8.0 with the HLS module and the OkHttp data source: the version inside the app's expo-video 3.0.16",
                    "android": json.loads(Path(a.android_info).read_text()) if a.android_info else None},
        "clientSeek": "expo-video player.currentTime = startTime (exact seek: ExoPlayer seekTo(ms) with default SeekParameters on Android, AVPlayer seek with zero tolerance on iOS), queued by queueReelInitialSeek and applied 240 ms after the player is created",
        "ladder": {"advertisedBandwidthBps": adv, "profile": hd["profileName"], "hdSource": [{k: v[k] for k in ("name", "width", "height", "bitrateKbps", "maxrateKbps", "bufsizeKbps", "audioBitrateKbps")} for v in hd["variants"]],
                   "sdSource720x576": [{k: v[k] for k in ("name", "width", "height", "bitrateKbps")} for v in sd["variants"]],
                   "codec": "H.264 main level 4.0 yuv420p, AAC 48 kHz, MPEG-TS segments, independent_segments", "x264Preset": hd["x264Preset"], "outputFps": hd["outputFps"],
                   "keyframes": "GOP = fps x segment seconds, keyint_min equal, scenecut off, forced keyframe at every segment boundary"},
        "segmentLengthsSeconds": sorted({r["segmentSeconds"] for r in pk}), "productionSegmentSeconds": {"short": 2, "long": 4},
        "excerpt": "videos longer than 600 s are cut to their first 600 s before packaging (stream copy)",
        "networkProfiles": prof["profiles"],
        "seeds": {"citationSelection": json.loads((run / "citations.json").read_text())["seed"], "bootstrapAndSignFlip": M.BOOT_SEED, "bootstrapResamples": M.RESAMPLES, "signFlipMonteCarloDraws": 10_000},
        "host": {"os": platform.platform(), "cpus": os.cpu_count(), "cpuModel": next((l.split(":", 1)[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")), None)},
        "files": files,
        "videos": {"count": len({r["video"] for r in pk}), "licence": "CC BY 4.0 (media.ccc.de talks, see eval/results/streaming for the list and hashes)", "testCopiesDeleted": False},
    }
    (run / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")
    print("wrote", run / "manifest.json")


if __name__ == "__main__":
    main()
