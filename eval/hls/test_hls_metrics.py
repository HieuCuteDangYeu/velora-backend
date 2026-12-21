import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import hls_metrics as M  # noqa: E402


def seek_session(issue=250.0, frame=1750.0, media=40.36, cited=40.37, net=None):
    net = net if net is not None else [
        {"url": "a/master.m3u8", "t0": 10, "tEnd": 120, "bytes": 500},                # before the seek: not counted per seek
        {"url": "a/0/seg0.ts", "t0": 240, "tEnd": 1200, "bytes": 600_000},            # started just before the seek, in flight
        {"url": "a/2/seg20.ts", "t0": 260, "tEnd": 1700, "bytes": 300_000},           # caused by the seek, done before the frame
        {"url": "a/2/seg21.ts", "t0": 1710, "tEnd": 2500, "bytes": 280_000},          # prefetch, done after the frame
    ]
    return {"spec": {"seek": {"target": cited, "mode": "exact"}}, "net": net,
            "page": {"seekIssuedAt": issue, "firstFrameAt": frame, "firstFrameMedia": media,
                     "events": [{"t": 900, "type": "hls.fragLoaded", "sn": 20, "level": 1, "start": 40.0, "dur": 2.0}]}}


class SeekMetrics(unittest.TestCase):
    def test_times_offset_and_bytes(self):
        m = M.seek_metrics(seek_session())
        self.assertTrue(m["ok"])
        self.assertEqual(m["tapToFrameMs"], 1750.0)
        self.assertEqual(m["seekToFrameMs"], 1500.0)
        self.assertAlmostEqual(m["seekOffsetSec"], -0.01)
        self.assertEqual(m["bytesPerSeek"], 300_000)           # only the request started after the seek and finished before the frame
        self.assertEqual(m["bytesSinceTap"], 500 + 600_000 + 300_000)
        self.assertEqual(m["requestsPerSeek"], 1)
        self.assertEqual(m["level"], 1)

    def test_a_session_that_never_showed_the_frame_is_not_ok(self):
        s = seek_session()
        s["page"]["firstFrameAt"] = None
        self.assertFalse(M.seek_metrics(s)["ok"])

    def test_segment_start_gives_a_negative_offset(self):
        s = seek_session(media=40.0, cited=41.4)
        self.assertAlmostEqual(M.seek_metrics(s)["seekOffsetSec"], -1.4)


def ev(t, type_, **kw):
    return {"t": t, "type": type_, **kw}


class Stalls(unittest.TestCase):
    def test_waiting_outside_a_seek_is_a_stall_and_ends_at_playing(self):
        events = [ev(5, "video.waiting"), ev(300, "firstFrame"), ev(5000, "video.waiting"), ev(7000, "video.playing"), ev(9000, "video.waiting"), ev(9500, "video.playing")]
        self.assertEqual(M.stalls(events, has_seek=False), [(5000, 7000), (9000, 9500)])

    def test_waiting_before_the_first_frame_and_during_a_seek_does_not_count(self):
        events = [ev(5, "video.waiting"), ev(100, "seekIssued"), ev(110, "video.seeking"), ev(115, "video.waiting"), ev(900, "firstFrameAtTarget"), ev(905, "video.seeked"),
                  ev(906, "video.playing")]
        self.assertEqual(M.stalls(events, has_seek=True), [])

    def test_a_stall_still_open_at_the_end_is_closed_at_finish(self):
        events = [ev(300, "firstFrame"), ev(4000, "video.waiting"), ev(6000, "finish")]
        self.assertEqual(M.stalls(events, has_seek=False), [(4000, 6000)])


def abr_session(window_events, samples_end=10.0, levels=(900_000, 1_700_000, 2_800_000), frags=()):
    ev_ = [ev(400, "firstFrame")] + list(window_events) + [
        ev(0.0, "hls.fragLoaded", sn=i, level=lv, start=2.0 * i, dur=2.0, bytes=1) for i, lv in enumerate(frags)] + [ev(60_000, "finish")]
    return {"spec": {}, "net": [{"url": "x", "t0": 0, "tEnd": 1000, "bytes": 1234}], "page": {"events": ev_, "samples": [{"t": 100, "ct": samples_end}], "levels": [{"bitrate": b} for b in levels]}}


class AbrMetrics(unittest.TestCase):
    def test_rebuffer_ratio_and_stall_count(self):
        s = abr_session([ev(10_000, "video.waiting"), ev(13_000, "video.playing")], frags=[0] * 5)
        m = M.abr_metrics(s)
        self.assertEqual(m["stallCount"], 1)
        self.assertEqual(m["stallMs"], 3000)
        self.assertAlmostEqual(m["rebufferRatio"], 3000 / (60_000 - 400))
        self.assertEqual(m["startupMs"], 400)

    def test_mean_bitrate_is_weighted_by_played_seconds_and_switches_are_counted(self):
        # five 2 s fragments cover 0-10 s: levels 0,0,2,2,1 -> (2*900k + 2*900k + 2*2800k + 2*2800k + 2*1700k) / 10
        m = M.abr_metrics(abr_session([], frags=[0, 0, 2, 2, 1]))
        self.assertAlmostEqual(m["meanBitrateKbps"], (900 * 4 + 2800 * 4 + 1700 * 2) / 10)
        self.assertEqual(m["switches"], 2)

    def test_fragments_after_the_played_range_are_ignored(self):
        m = M.abr_metrics(abr_session([], samples_end=4.0, frags=[0, 0, 2, 2, 2]))
        self.assertEqual(m["switches"], 0)
        self.assertAlmostEqual(m["meanBitrateKbps"], 900.0)

    def test_the_last_load_of_a_fragment_wins(self):
        s = abr_session([], frags=[0, 0])
        s["page"]["events"].append(ev(5, "hls.fragLoaded", sn=1, level=2, start=2.0, dur=2.0, bytes=1))
        self.assertEqual(M.abr_metrics(s)["switches"], 1)


class Statistics(unittest.TestCase):
    def test_percentile_known_answers(self):
        xs = list(range(1, 101))
        self.assertAlmostEqual(M.percentile(xs, 0.5), 50.5)
        self.assertAlmostEqual(M.percentile(xs, 0.95), 95.05)
        self.assertEqual(M.percentile([7], 0.95), 7)

    def test_summary_of_identical_videos_has_a_degenerate_interval(self):
        vals = [10.0] * 6
        s = M.summarize(vals, ["a", "a", "b", "b", "c", "c"], resamples=200)
        self.assertEqual((s["median"], s["median_lo"], s["median_hi"], s["max"], s["videos"]), (10.0, 10.0, 10.0, 10.0, 3))

    def test_summary_interval_covers_the_estimate_and_resamples_videos(self):
        vals = [1, 2, 3, 10, 11, 12, 20, 21, 22]
        s = M.summarize(vals, [1, 1, 1, 2, 2, 2, 3, 3, 3], resamples=500)
        self.assertLessEqual(s["median_lo"], s["median"])
        self.assertGreaterEqual(s["median_hi"], s["median"])
        self.assertGreater(s["median_hi"] - s["median_lo"], 0)

    def test_paired_test_with_every_video_lower_is_the_smallest_possible_p(self):
        videos = [f"v{i}" for i in range(9)]
        a = {i: 1.0 for i in range(9)}
        b = {i: 2.0 + 0.1 * i for i in range(9)}
        t = M.paired_by_video(a, b, {i: videos[i] for i in range(9)})
        self.assertAlmostEqual(t["p"], 2 / 512)     # nine videos, all the same sign: 2 / 2^9
        self.assertTrue(t["exact"])
        self.assertEqual((t["videos_lower"], t["videos_higher"], t["videos"]), (9, 0, 9))
        self.assertLess(t["mean_diff"], 0)

    def test_paired_test_with_no_difference(self):
        t = M.paired_by_video({1: 1.0, 2: 2.0}, {1: 1.0, 2: 2.0}, {1: "a", 2: "b"})
        self.assertEqual(t["p"], 1.0)

    def test_only_shared_keys_are_paired(self):
        t = M.paired_by_video({1: 1.0, 2: 5.0}, {2: 4.0, 3: 0.0}, {1: "a", 2: "b", 3: "c"})
        self.assertEqual(t["n"], 1)
        self.assertEqual(t["mean_diff"], 1.0)

    def test_holm_adjusts_in_order(self):
        h = M.holm([{"p": 0.01}, {"p": 0.04}, {"p": 0.03}])
        self.assertEqual([round(x["p_holm"], 3) for x in h], [0.03, 0.06, 0.06])


if __name__ == "__main__":
    unittest.main()
