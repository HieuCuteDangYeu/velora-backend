"""analyze.py end to end on a synthetic run whose answers are known by construction."""
import csv
import gzip
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyze as A  # noqa: E402

VIDEOS = [f"shortLane-v{i}" for i in range(3)] + [f"long-v{i}" for i in range(3)]


def seek_session(cit, seg, profile, mode, rep, seek_to_frame, variant="first"):
    cited = 40.0
    shown = cited if mode == "exact" else cited - 1.0   # the segment-start seek shows a frame 1 s early
    return {"id": f"seek|{cit}|seg{seg}|{profile}|{mode}|r{rep}", "kind": "seek", "seg": seg, "profile": profile, "mode": mode, "variant": variant, "rep": rep, "video": cit.split(":")[0], "citation": cit,
            "spec": {"seek": {"target": cited, "mode": mode}}, "net": [{"url": "x", "t0": 300, "tEnd": 400, "bytes": 1000 * seg}],
            "page": {"seekIssuedAt": 250.0, "firstFrameAt": 250.0 + seek_to_frame, "firstFrameMedia": shown, "events": []}}


def make_run(tmp: Path, faster_with_longer=False) -> Path:
    cits = [{"id": f"{v}:{i}", "lane": "short" if v.startswith("shortLane") else "long", "video": v, "hd": True, "startSec": 40.0} for v in VIDEOS for i in range(2)]
    (tmp / "citations.json").write_text(json.dumps({"citations": cits, "videos": [{"video": v, "lane": "short" if v.startswith("shortLane") else "long", "hd": True, "packagedSeconds": 100.0} for v in VIDEOS]}))
    pk = []
    for v in VIDEOS:
        for seg in A.SEGS:
            pk.append({"video": v, "segmentSeconds": seg, "packagedSeconds": 120.0, "files": int(120 / seg) * 3 + 4, "playlistBytes": 1000 * int(120 / seg), "segmentBytes": 6_000_000,
                       "packagingCpuS": 100.0 + seg, "packagingWallS": 30.0, "renditions": 3})
    (tmp / "packaging.jsonl").write_text("\n".join(json.dumps(r) for r in pk) + "\n")
    rows = []
    for c in cits:
        for seg in A.SEGS:
            for prof in A.PROFILES:
                t = (3000 - 100 * seg) if faster_with_longer else 1000 * seg   # a known answer: time to frame is 1000 ms x seg length
                for variant in ("first", "low"):
                    for rep in (0, 1):
                        rows.append(seek_session(c["id"], seg, prof, "exact", rep, t, variant))
                    rows.append(seek_session(c["id"], seg, prof, "segstart", 0, t, variant))
    with gzip.open(tmp / "sessions-seek.jsonl.gz", "wt") as f:
        f.write("\n".join(json.dumps(r) for r in rows) + "\n")
    return tmp


def read(path):
    with open(path) as f:
        return list(csv.DictReader(f))


class Analysis(unittest.TestCase):
    def run_main(self, tmp, *extra):
        sys.argv = ["analyze.py", str(tmp), *extra]
        A.main()

    def test_summary_tests_and_the_check_mode(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = make_run(Path(d))
            self.run_main(tmp)
            seek = read(tmp / "seek_summary.csv")
            row = next(r for r in seek if (r["variant"], r["lane"], r["segmentSeconds"], r["profile"], r["mode"], r["metric"]) == ("first", "all", "4", "c3", "exact", "seekToFrameMs"))
            self.assertEqual(float(row["median"]), 4000.0)
            self.assertEqual(int(row["citations"]), 12)
            self.assertEqual(int(row["videos"]), 6)
            off = next(r for r in seek if (r["variant"], r["lane"], r["segmentSeconds"], r["profile"], r["mode"], r["metric"]) == ("first", "short", "2", "c8", "segstart", "seekOffsetAbsSec"))
            self.assertAlmostEqual(float(off["median"]), 1.0)
            exact_off = next(r for r in seek if (r["variant"], r["lane"], r["segmentSeconds"], r["profile"], r["mode"], r["metric"]) == ("first", "all", "2", "c8", "exact", "seekOffsetAbsSec"))
            self.assertEqual(float(exact_off["max"]), 0.0)
            tests = read(tmp / "segment_tests.csv")
            t = next(r for r in tests if (r["variant"], r["scope"], r["metric"], r["mode"], r["comparison"], r["profile"]) == ("first", "all", "seekToFrameMs", "exact", "2s vs 4s", "c3"))
            self.assertEqual(float(t["mean_diff"]), -2000.0)          # 2 s is faster than 4 s by exactly 2000 ms
            self.assertEqual(int(t["videos_lower"]), 6)
            self.assertAlmostEqual(float(t["p"]), 2 / 64)             # six videos all the same way: 2 / 2^6
            self.assertGreater(float(t["p_holm"]), float(t["p"]))
            pk = next(r for r in tests if r["metric"] == "packagingCpuSPerMin" and r["comparison"] == "2s vs 4s")
            self.assertAlmostEqual(float(pk["mean_diff"]), (102 - 104) / 2)   # cpu seconds per video minute: (100+seg)/2 minutes
            self.run_main(tmp, "--check")                              # the committed files reproduce

    def test_failed_sessions_are_counted_and_not_averaged(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = make_run(Path(d))
            rows = [json.loads(x) for x in gzip.open(tmp / "sessions-seek.jsonl.gz", "rt").read().splitlines()]
            rows[0]["page"]["firstFrameAt"] = None
            with gzip.open(tmp / "sessions-seek.jsonl.gz", "wt") as f:
                f.write("\n".join(json.dumps(r) for r in rows) + "\n")
            self.run_main(tmp)
            seek = read(tmp / "seek_summary.csv")
            first = rows[0]
            row = next(r for r in seek if (r["variant"], r["lane"], r["segmentSeconds"], r["profile"], r["mode"], r["metric"]) == (first["variant"], "all", str(first["seg"]), first["profile"], first["mode"], "seekToFrameMs"))
            self.assertEqual(int(row["failedSessions"]), 1)
            self.assertEqual(int(row["citations"]), 12)       # the citation's other repeat still counts
            self.assertEqual(float(row["median"]), 1000.0 * first["seg"])
            other = next(r for r in seek if (r["variant"], r["lane"], r["segmentSeconds"], r["profile"], r["mode"], r["metric"]) == (first["variant"], "all", str(first["seg"]), "c8", first["mode"], "seekToFrameMs"))
            self.assertEqual(int(other["failedSessions"]), 0)

    def test_packaging_per_minute_normalisation(self):
        per = A.packaging_per_video([{"video": "v", "segmentSeconds": 2, "packagedSeconds": 120.0, "files": 183, "playlistBytes": 2048, "segmentBytes": 12_000_000,
                                      "packagingCpuS": 240.0, "packagingWallS": 60.0, "renditions": 3}])
        r = per[("v", 2)]
        self.assertAlmostEqual(r["filesPerMin"], 91.5)
        self.assertAlmostEqual(r["playlistKBPerMin"], 1.0)
        self.assertAlmostEqual(r["segmentMBPerMin"], 6.0)
        self.assertAlmostEqual(r["packagingCpuSPerMin"], 120.0)


class Retime(unittest.TestCase):
    def test_idle_and_main_run_numbers_are_paired_by_video(self):
        def row(video, seg, wall, cpu):
            return {"video": video, "segmentSeconds": seg, "packagedSeconds": 120, "files": 10, "playlistBytes": 1000, "segmentBytes": 1_000_000, "packagingCpuS": cpu, "packagingWallS": wall, "renditions": 3}
        idle = [row("a", 2, 20, 80), row("b", 2, 40, 160)]
        busy = [row("a", 2, 30, 90), row("b", 2, 60, 170), row("c", 2, 99, 999)]
        rows = A.retime_summary(idle, busy)
        got = {(r["metric"], r["measured"]): r for r in rows}
        self.assertEqual(set(r["videos"] for r in rows), {"2"} if rows and isinstance(rows[0]["videos"], str) else {2})
        self.assertAlmostEqual(got[("packagingWallSPerMin", "idle")]["mean"], (10 + 20) / 2)      # 20 s and 40 s per 2 minutes
        self.assertAlmostEqual(got[("packagingWallSPerMin", "main run")]["mean"], (15 + 30) / 2)  # video c is not in the idle run and is left out
        self.assertAlmostEqual(got[("packagingCpuSPerMin", "idle")]["mean"], (40 + 80) / 2)


if __name__ == "__main__":
    unittest.main()
