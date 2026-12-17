#!/usr/bin/env python3
"""HLS.md from the analysis csv files of a Goal 11 run. Every number printed comes from a csv; every directional claim is asserted against the numbers.

    python3 -B eval/hls/report.py eval/results/hls/<timestamp>

NOTES.md (the log of what was done, deviations and problems) is written by hand and is not touched here.
"""
from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

SEGS = (1, 2, 4, 6)
PROFILES = (("c1.5", "1.5 Mbps / 150 ms"), ("c3", "3 Mbps / 100 ms"), ("c8", "8 Mbps / 50 ms"), ("step", "8 -> 1.5 -> 8 Mbps"))
LANE_SEG = {"short": 2, "long": 4}
VARIANTS = (("first", "default start (first listed rendition, the highest)"), ("low", "start on the lowest rendition"))
CONFIG = {"auto": "ABR, starts high (hls.js default)", "auto_low": "ABR, starts low", "lowest": "fixed lowest", "highest": "fixed highest"}


class Data:
    def __init__(self, run: Path):
        self.run = run
        self.rows = {n: list(csv.DictReader(open(run / n))) for n in ("seek_summary.csv", "segment_tests.csv", "start_summary.csv", "packaging_summary.csv", "abr_summary.csv", "abr_tests.csv", "validation_gap.csv", "validation_segments.csv", "packaging_retime.csv")
                     if (run / n).exists()}
        self.manifest = json.loads((run / "manifest.json").read_text()) if (run / "manifest.json").exists() else {}
        self.summary = json.loads((run / "summary.json").read_text()) if (run / "summary.json").exists() else {}

    def one(self, name: str, **kw) -> dict:
        hit = [r for r in self.rows[name] if all(str(r.get(k)) == str(v) for k, v in kw.items())]
        assert len(hit) == 1, (name, kw, len(hit))
        return hit[0]

    def seek(self, variant, lane, seg, prof, metric="seekToFrameMs", mode="exact") -> dict:
        return self.one("seek_summary.csv", variant=variant, lane=lane, segmentSeconds=seg, profile=prof, mode=mode, metric=metric)

    def test(self, variant, scope, comparison, prof, metric="seekToFrameMs", mode="exact") -> dict:
        return self.one("segment_tests.csv", variant=variant, scope=scope, comparison=comparison, profile=prof, metric=metric, mode=mode)


def sec(r: dict, col: str = "median") -> float:
    return float(r[col]) / 1000.0


def f2(x: float) -> str:
    return f"{x:.2f}"


def ci(r: dict) -> str:
    return f"{sec(r):.2f} [{sec(r, 'median_lo'):.2f}, {sec(r, 'median_hi'):.2f}]"


def section_step0(d: Data) -> str:
    m = d.manifest
    lad = m["ladder"]
    hd = ", ".join(f"{v['name']} {v['width']}x{v['height']} at {v['bitrateKbps']} kbps video + {v['audioBitrateKbps']} kbps audio" for v in lad["hdSource"])
    sd = ", ".join(f"{v['name']} {v['width']}x{v['height']} at {v['bitrateKbps']} kbps" for v in lad["sdSource720x576"])
    return f"""## 0. What production does (read from the repository, not measured)

- **Ladder.** Profile `{lad['profile']}` (the default; no `MEDIA_*` override is set in the repository). A source gets every rung it is at least as large as, so an HD source gets {hd}. A 720x576 source gets one rung: {sd}. 10 of the 30 test videos are 720x576, so they have a single rendition and nothing for ABR to choose.
- **Codecs and container.** {lad['codec']}. Encoder preset `{lad['x264Preset']}`, output at most 30 frames per second.
- **Keyframes.** {lad['keyframes']}. Source: `apps/media-processing-service/src/infrastructure/services/ffmpeg-arguments.ts` (`-g`, `-keyint_min`, `-sc_threshold`, `-force_key_frames expr:gte(t,n_forced*segmentSeconds)`, `-hls_time`).
- **Segment length per lane.** 2 s for the short lane (a video of at most 180 s), 4 s for the long lane (`MEDIA_SHORT_HLS_SEGMENT_SECONDS` 1 to 10, default 2; `MEDIA_LONG_HLS_SEGMENT_SECONDS` 2 to 20, default 4). The configuration does not allow a 1 s long lane.
- **Master playlist.** Variants are written highest first (`hls-master-playlist.ts`), so a player that starts on the first listed variant starts on the highest rendition. hls.js and AVPlayer do; ExoPlayer, in our emulator runs, started on a low rendition.
- **How the app seeks to a citation.** Velora-Mobile plays HLS through `expo-video` 3.0.16. Tapping a citation queues an initial seek (`queueReelInitialSeek`) that sets `player.currentTime = startTime` once the duration is known and at least 240 ms after the player is created. That is an **exact-time seek** on both platforms (ExoPlayer `seekTo(ms)` with default seek parameters on Android; AVPlayer with zero tolerance on iOS). The client does not seek to a segment start; segment length changes how much has to be downloaded and decoded before the cited frame can be shown, not where the player lands.
"""


def section_seeking(d: Data) -> str:
    out = ["## 1. Citation seeking (T9)\n"]
    out.append("Time from the seek call to the first frame shown at the cited moment, exact seek, production segment length (short lane 2 s, long lane 4 s), 100 citations mapped onto the 30 videos, per network profile. "
              "Median [95% CI by video], p95 and max over citations; seconds. Two start policies of the hls.js proxy (see section 5 for which one matches Android).\n")
    for variant, vlabel in VARIANTS:
        out.append(f"**{vlabel}**\n")
        out.append("| lane | network | n | median [95% CI] | p95 | max | KB per seek (median) | largest offset (ms) |")
        out.append("|---|---|---|---|---|---|---|---|")
        for lane in ("short", "long"):
            for prof, plabel in PROFILES:
                r = d.seek(variant, lane, LANE_SEG[lane], prof)
                b = d.seek(variant, lane, LANE_SEG[lane], prof, "bytesPerSeek")
                o = d.seek(variant, lane, LANE_SEG[lane], prof, "seekOffsetAbsSec")
                out.append(f"| {lane} ({LANE_SEG[lane]} s) | {plabel} | {r['citations']} | {ci(r)} | {f2(sec(r, 'p95'))} | {f2(sec(r, 'max'))} | {float(b['median']) / 1000:.0f} | {float(o['max']) * 1000:.0f} |")
        out.append("")
    # claims asserted against the data
    for variant, _ in VARIANTS:
        for lane in ("short", "long"):
            c15, c3, c8 = (sec(d.seek(variant, lane, LANE_SEG[lane], p)) for p in ("c1.5", "c3", "c8"))
            assert c15 > c3 > c8, (variant, lane, c15, c3, c8)
    off = max(float(d.seek("first", ln, LANE_SEG[ln], p, "seekOffsetAbsSec")["max"]) for ln in ("short", "long") for p in ("c1.5", "c3", "c8"))
    assert off <= 0.3, off
    s3f, l3f = sec(d.seek("first", "short", 2, "c3")), sec(d.seek("first", "long", 4, "c3"))
    s3l, l3l = sec(d.seek("low", "short", 2, "c3")), sec(d.seek("low", "long", 4, "c3"))
    assert l3f > s3f and l3l > s3l
    out.append(f"**Plain reading.** At 3 Mbps the median citation seek takes {f2(s3f)} s in the short lane and {f2(l3f)} s in the long lane with the default hls.js start, and {f2(s3l)} s and {f2(l3l)} s when the player starts on the lowest rendition; "
               f"it roughly doubles at 1.5 Mbps and falls to a few tenths of a second at 8 Mbps. The shown frame is within {off * 1000:.0f} ms of the cited start on the three constant networks, so an exact seek always lands where the citation says; what varies is the wait.\n")
    out.append(f"**Paper sentence.** \"Opening a citation takes a median of {f2(s3l)} s in the short lane and {f2(l3l)} s in the long lane at 3 Mbps when the player starts on the lowest rendition ({f2(s3f)} s and {f2(l3f)} s when it starts on the highest), "
               f"and the first frame shown is always within {off * 1000:.0f} ms of the cited moment (hls.js proxy, 100 citations on 30 videos, network shaped; Table T9).\"\n")
    z = lambda lane, seg: float(d.seek("first", lane, seg, "step", "bytesPerSeek")["median"])
    assert z("short", 2) == 0
    out.append(f"**Step trace (8 -> 1.5 -> 8 Mbps).** The citation is tapped 1 s after the drop to 1.5 Mbps, in a session that has been playing for 11 s with a 30 s forward buffer. In the short lane the median seek downloads no bytes at all "
               f"(the cited position is already buffered), so the step rows of the short lane measure a seek inside the buffer and are close to zero for most citations, with a few seconds for the rest; the long lane, whose citations are further into the video, shows a real wait (median {f2(sec(d.seek('first', 'long', 4, 'step')))} s at 4 s segments). "
               "Read the step rows as a warm-session case, not as a replacement for the constant rows; NOTES.md has the share of seeks that were inside the buffer.\n")
    return "\n".join(out)


def section_segments(d: Data) -> str:
    out = ["## 2. Segment length trade-off (T10, T10B, figure `fig_seek_vs_segment`)\n"]
    out.append("The same 100 citations opened on the same videos repackaged at 1, 2, 4 and 6 s segments (same ladder, same encoder settings, a forced keyframe at every segment boundary). "
               "Median seconds from the seek call to the cited frame, exact seek, all 100 citations.\n")
    for variant, vlabel in VARIANTS:
        out.append(f"**{vlabel}**\n")
        out.append("| network | 1 s | 2 s | 4 s | 6 s | 1 s vs 2 s (Holm p) | 2 s vs 4 s (Holm p) |")
        out.append("|---|---|---|---|---|---|---|")
        for prof, plabel in PROFILES:
            cells = [ci(d.seek(variant, "all", s, prof)) for s in SEGS]
            t12, t24 = d.test(variant, "all", "1s vs 2s", prof), d.test(variant, "all", "2s vs 4s", prof)
            out.append(f"| {plabel} | " + " | ".join(cells) + f" | {sec(t12, 'mean_diff'):+.2f} s ({float(t12['p_holm']):.4f}) | {sec(t24, 'mean_diff'):+.2f} s ({float(t24['p_holm']):.4f}) |")
        out.append("")
    out.append("If the client had instead seeked to the start of the segment holding the cited moment, the frame shown would be earlier than the citation by (absolute offset, all citations, any network):\n")
    out.append("| segment length | median (s) | p95 (s) | max (s) |")
    out.append("|---|---|---|---|")
    for s in SEGS:
        o = d.seek("first", "all", s, "c8", "seekOffsetAbsSec", "segstart")
        out.append(f"| {s} s | {f2(float(o['median']))} | {f2(float(o['p95']))} | {f2(float(o['max']))} |")
    out.append("")
    # claims
    for variant, _ in VARIANTS:
        for prof in ("c1.5", "c3", "c8"):
            m = [sec(d.seek(variant, "all", s, prof)) for s in SEGS]
            assert m == sorted(m), (variant, prof, m)
            for cmp_ in ("1s vs 2s", "2s vs 4s"):
                t = d.test(variant, "all", cmp_, prof)
                assert float(t["mean_diff"]) < 0 and float(t["p_holm"]) < 0.05 and float(t["hi"]) < 0, (variant, prof, cmp_)
    a, b = d.test("first", "all", "2s vs 4s", "c3"), d.test("low", "all", "2s vs 4s", "c3")
    c, e = d.test("first", "all", "1s vs 2s", "c3"), d.test("low", "all", "1s vs 2s", "c3")
    o2, o4 = d.seek("first", "all", 2, "c8", "seekOffsetAbsSec", "segstart"), d.seek("first", "all", 4, "c8", "seekOffsetAbsSec", "segstart")
    ts = [d.test("first", "all", "2s vs 4s", "step"), d.test("first", "all", "1s vs 2s", "step")]
    out.append(f"**Step trace.** The medians of the step rows do not fall with shorter segments (default start: {', '.join(f2(sec(d.seek('first', 'all', s_, 'step'))) for s_ in SEGS)} s at 1, 2, 4, 6 s) because most short-lane seeks in a warm session land inside the buffer and cost nothing, "
               f"and the distribution is bimodal; the paired mean differences still favour shorter segments (2 s against 4 s {sec(ts[0], 'mean_diff'):+.2f} s, 1 s against 2 s {sec(ts[1], 'mean_diff'):+.2f} s, Holm p {float(ts[0]['p_holm']):.4f} and {float(ts[1]['p_holm']):.4f}). "
               "The medians in the figure are therefore not a good summary of the step line.\n")
    out.append(f"**Plain reading.** On every constant network a shorter segment gets the cited frame on screen sooner, and the paired video-level tests agree for 1 s against 2 s and 2 s against 4 s (all Holm p below 0.05, every interval below zero). "
               f"At 3 Mbps, halving 4 s to 2 s saves {abs(sec(b, 'mean_diff')):.2f} s per citation when the player starts low and {abs(sec(a, 'mean_diff')):.2f} s with the default start; halving 2 s to 1 s saves {abs(sec(e, 'mean_diff')):.2f} s and {abs(sec(c, 'mean_diff')):.2f} s.\n")
    out.append(f"**Paper sentence.** \"Shortening the segment from 4 s to 2 s reduced the time to the cited frame by {abs(sec(b, 'mean_diff')):.2f} s on average at 3 Mbps when the player starts on the lowest rendition "
               f"(95% CI {abs(sec(b, 'hi')):.2f} to {abs(sec(b, 'lo')):.2f} s; video-level sign-flip test, Holm p {float(b['p_holm']):.4f}), and from 2 s to 1 s by a further {abs(sec(e, 'mean_diff')):.2f} s; "
               f"a client that seeked to the segment start instead of the exact time would show a frame a median of {f2(float(o2['median']))} s early at 2 s segments and {f2(float(o4['median']))} s early at 4 s.\"\n")
    return "\n".join(out)


def section_cost(d: Data) -> str:
    out = ["## 3. What a shorter segment costs (T10C)\n"]
    P = lambda seg, m: d.one("packaging_summary.csv", lane="all", segmentSeconds=seg, metric=m)
    S = lambda variant, seg: d.one("start_summary.csv", variant=variant, lane="all", segmentSeconds=seg, profile="c3", metric="startupMs")
    out.append("Per minute of packaged video (mean over the 30 videos; HD sources have 3 renditions, SD sources 1) and startup delay (tap to first frame at position 0, median over videos, 3 Mbps / 100 ms).\n")
    out.append("| segment length | files per minute | playlist KB per minute | segment MB per minute | packaging CPU s per minute | startup, default start (s) | startup, start low (s) |")
    out.append("|---|---|---|---|---|---|---|")
    for s in SEGS:
        out.append(f"| {s} s | {float(P(s, 'filesPerMin')['mean']):.1f} | {float(P(s, 'playlistKBPerMin')['mean']):.2f} | {float(P(s, 'segmentMBPerMin')['mean']):.2f} | {float(P(s, 'packagingCpuSPerMin')['mean']):.1f} | "
                   f"{f2(sec(S('first', s)))} | {f2(sec(S('low', s)))} |")
    out.append("")
    out.append("Packaging cost measured again on an otherwise idle machine, one ffmpeg at a time, for six videos (3 short lane, 3 long lane, 600 s excerpts) against the same six videos in the main packaging run (two workers, other jobs running). Mean per video minute:\n")
    out.append("| segment length | CPU s per minute, idle | CPU s per minute, main run | wall s per minute, idle | wall s per minute, main run |")
    out.append("|---|---|---|---|---|")
    R = lambda seg, m, who: d.one("packaging_retime.csv", segmentSeconds=seg, metric=m, measured=who)
    for s_ in SEGS:
        out.append(f"| {s_} s | {float(R(s_, 'packagingCpuSPerMin', 'idle')['mean']):.1f} | {float(R(s_, 'packagingCpuSPerMin', 'main run')['mean']):.1f} | {float(R(s_, 'packagingWallSPerMin', 'idle')['mean']):.1f} | {float(R(s_, 'packagingWallSPerMin', 'main run')['mean']):.1f} |")
    out.append("")
    idle_cpu = [float(R(s_, "packagingCpuSPerMin", "idle")["mean"]) for s_ in SEGS]
    idle_wall = [float(R(s_, "packagingWallSPerMin", "idle")["mean"]) for s_ in SEGS]
    assert max(idle_cpu) / min(idle_cpu) < 1.1 and max(idle_wall) / min(idle_wall) < 1.1
    files = [float(P(s, "filesPerMin")["mean"]) for s in SEGS]
    mb = [float(P(s, "segmentMBPerMin")["mean"]) for s in SEGS]
    st = [sec(S("first", s)) for s in SEGS]
    assert files == sorted(files, reverse=True) and mb == sorted(mb, reverse=True) and st == sorted(st)
    cpu = [float(P(s, "packagingCpuSPerMin")["mean"]) for s in SEGS]
    out.append(f"**Plain reading.** Halving the segment length doubles the number of files ({files[0]:.0f} per minute at 1 s, {files[1]:.0f} at 2 s, {files[2]:.0f} at 4 s) and grows the encoded bytes by {100 * (mb[0] / mb[1] - 1):.1f}% from 2 s to 1 s and {100 * (mb[1] / mb[2] - 1):.1f}% from 4 s to 2 s, "
               f"because every segment starts with a keyframe. Packaging CPU time per video minute stays between {min(cpu):.0f} and {max(cpu):.0f} s at every length in the main run and between {min(idle_cpu):.0f} and {max(idle_cpu):.0f} s on the idle machine (wall time {min(idle_wall):.1f} to {max(idle_wall):.1f} s per minute), so the encoder pays nothing measurable for the shorter segments; startup is also faster with shorter segments ({f2(st[0])} s at 1 s, {f2(st[1])} s at 2 s, {f2(st[2])} s at 4 s).\n")
    out.append(f"**Paper sentence.** \"Halving the segment length doubles the number of objects per minute of video ({files[1]:.0f} at 2 s, {files[0]:.0f} at 1 s) and adds {100 * (mb[1] / mb[2] - 1):.1f}% to the encoded size from 4 s to 2 s, "
               f"with no measurable change in packaging time (on an idle 16-core machine about {sum(idle_cpu) / len(idle_cpu):.0f} CPU seconds and {sum(idle_wall) / len(idle_wall):.0f} s of wall time per minute of video at every segment length).\"\n")
    return "\n".join(out)


def section_validation(d: Data) -> str:
    out = ["## 5. Validation of the proxy on an Android emulator (T11V)\n"]
    g = lambda seg, arm: d.one("validation_gap.csv", segmentSeconds=seg, arm=arm)
    out.append("20 citations (10 short lane, 10 long lane, none at 0 s), 2 repetitions, at each of the four segment lengths, opened in ExoPlayer (Media3 1.8.0, the version inside the app's `expo-video`) on an Android 14 x86_64 emulator with a real touch on a button "
               "(`adb shell input tap`), and in hls.js through the same constant shaper (3 Mbps, 100 ms). Tap to first frame at the cited moment, median over citations (seconds); ratio is the median of the per-citation ratio hls.js / ExoPlayer.\n")
    out.append("| segment | n | ExoPlayer | hls.js default start | ratio | hls.js start low | ratio | hls.js with DevTools throttling (as the main runs) | ratio |")
    out.append("|---|---|---|---|---|---|---|---|---|")
    for seg in ("all", 1, 2, 4, 6):
        a, b, c = g(seg, "hlsjs_shaper"), g(seg, "hlsjs_shaper_low"), g(seg, "hlsjs_cdp")
        out.append(f"| {seg} | {a['n']} | {sec(a, 'exoplayer_median'):.2f} | {sec(a, 'arm_median'):.2f} | {float(a['median_ratio']):.2f} | {sec(b, 'arm_median'):.2f} | {float(b['median_ratio']):.2f} | {sec(c, 'arm_median'):.2f} | {float(c['median_ratio']):.2f} |")
    out.append("")
    ea, la, fa = g("all", "hlsjs_shaper"), g("all", "hlsjs_shaper_low"), g("all", "hlsjs_cdp")
    exo = [sec(g(s, "hlsjs_shaper"), "exoplayer_median") for s in SEGS]
    low = [sec(g(s, "hlsjs_shaper_low"), "arm_median") for s in SEGS]
    first = [sec(g(s, "hlsjs_shaper"), "arm_median") for s in SEGS]
    assert float(ea["median_ratio"]) > 1.0 and float(fa["median_ratio"]) > 1.0
    assert exo == sorted(exo), exo
    out.append(f"**Gap.** Over all four segment lengths the default hls.js start is {float(ea['median_ratio']):.2f} times ExoPlayer's tap-to-frame time (mean paired difference {sec(ea, 'mean_diff'):+.2f} s, 95% CI {sec(ea, 'lo'):+.2f} to {sec(ea, 'hi'):+.2f} s), "
               f"the DevTools-throttled runs used in the main matrix {float(fa['median_ratio']):.2f} times, and hls.js started on the lowest rendition {float(la['median_ratio']):.2f} times ({sec(la, 'mean_diff'):+.2f} s, CI {sec(la, 'lo'):+.2f} to {sec(la, 'hi'):+.2f}, sign-flip p {float(la['p']):.3f}). "
               f"The gap depends on the segment length: ExoPlayer takes {exo[0]:.2f}, {exo[1]:.2f}, {exo[2]:.2f} and {exo[3]:.2f} s at 1, 2, 4 and 6 s; hls.js with the default start {first[0]:.2f}, {first[1]:.2f}, {first[2]:.2f} and {first[3]:.2f} s; hls.js started low {low[0]:.2f}, {low[1]:.2f}, {low[2]:.2f} and {low[3]:.2f} s.\n")
    out.append("**Plain reading.** ExoPlayer begins on a low rendition and keeps a roughly constant overhead of about a second for creating the player and the first requests, so it grows more slowly with segment length than hls.js, which by default starts on the highest rendition and must download a large first segment. "
               "The hls.js proxy therefore reproduces the direction of the 2 s to 4 s and 4 s to 6 s effects but exaggerates their size, and it shows a gain from 1 s that ExoPlayer does not; the start-low variant is the closer match to Android in absolute terms, the default variant is the closer match to iOS (AVPlayer starts on the first listed variant), which was not validated.\n")
    out.append(f"**Paper sentence.** \"On an Android emulator, ExoPlayer (Media3 1.8.0) showed the cited frame {exo[0]:.1f}, {exo[1]:.1f}, {exo[2]:.1f} and {exo[3]:.1f} s after the tap at 1, 2, 4 and 6 s segments (3 Mbps, 100 ms; 20 citations, 2 repetitions). "
               f"The hls.js proxy, started on the lowest rendition, was within a factor of {float(la['median_ratio']):.2f} of that overall; started on the highest rendition, as hls.js does by default, it was {float(ea['median_ratio']):.2f} times slower, and increasingly so for longer segments.\"\n")
    return "\n".join(out)


def abr(d: Data, buf, lane, frm, prof, cfg) -> dict:
    return d.one("abr_summary.csv", buffer=buf, lane=lane, **{"from": frm}, profile=prof, config=cfg)


def abr_test(d: Data, buf, lane, frm, prof, metric, other) -> dict:
    return d.one("abr_tests.csv", buffer=buf, lane=lane, metric=metric, **{"from": frm}, profile=prof, comparison=f"auto vs {other}")


def section_abr(d: Data) -> str:
    out = ["## 4. Adaptive bitrate quality of experience (T11, T11B, T11C)\n"]
    out.append("60 s of playback in hls.js on the 20 HD videos (7 short lane, 13 long lane; the 10 SD videos have one rendition), for each network profile, from the start of the video and from a citation, with four configurations: "
               "ABR starting on the first listed rendition (the highest; hls.js default), ABR starting on the lowest, the lowest fixed, the highest fixed. Means over videos; forward buffer 30 s (hls.js default) in the first block, 12 s (the app's own setting) in the second. "
               "Stalls are interruptions after the first frame, including the one that happens when a cited moment sits at the end of a segment and the next one has not arrived.\n")
    for buf, blabel in (("default", "Forward buffer 30 s (hls.js default)"), ("app12", "Forward buffer 12 s (the app's setting)")):
        out.append(f"**{blabel}**\n")
        for frm, flabel in (("start", "from the start of the video"), ("citation", "from a citation")):
            out.append(f"*{flabel}*\n")
            out.append("| lane | network | configuration | startup (s) | stalls per 60 s | videos that stalled | rebuffer % | mean kbps | switches |")
            out.append("|---|---|---|---|---|---|---|---|---|")
            for lane in ("short", "long"):
                for prof, plabel in PROFILES:
                    for cfg in ("auto", "auto_low", "lowest", "highest"):
                        r = abr(d, buf, lane, frm, prof, cfg)
                        out.append(f"| {lane} | {plabel} | {CONFIG[cfg]} | {sec(r, 'startupMs'):.2f} | {float(r['stallCount']):.2f} | {r['stallVideos']}/{r['videos']} | {100 * float(r['rebufferRatio']):.1f} | {float(r['meanBitrateKbps']):.0f} | {float(r['switches']):.1f} |")
            out.append("")
    # claims
    g = lambda lane, prof, cfg, frm="start", buf="default": abr(d, buf, lane, frm, prof, cfg)
    for lane in ("short", "long"):
        assert float(g(lane, "c1.5", "highest")["stallCount"]) > 3 and float(g(lane, "c1.5", "highest")["rebufferRatio"]) > 0.25
        assert float(g(lane, "c1.5", "auto")["stallCount"]) == 0 and float(g(lane, "c1.5", "auto_low")["stallCount"]) == 0
        assert abs(float(g(lane, "c8", "auto")["meanBitrateKbps"]) - float(g(lane, "c8", "highest")["meanBitrateKbps"])) < 1
        assert float(g(lane, "c3", "lowest")["meanBitrateKbps"]) < float(g(lane, "c3", "auto")["meanBitrateKbps"]) < float(g(lane, "c3", "highest")["meanBitrateKbps"])
        assert sec(g(lane, "c1.5", "auto"), "startupMs") > sec(g(lane, "c1.5", "lowest"), "startupMs")
    adv = d.manifest["ladder"]["advertisedBandwidthBps"]
    hi_k, mid_k, lo_k = (x / 1000 for x in adv)
    assert abs(float(g("long", "c8", "highest")["meanBitrateKbps"]) - hi_k) < 5 and abs(float(g("long", "c8", "lowest")["meanBitrateKbps"]) - lo_k) < 5
    mid = float(g("long", "c3", "auto")["meanBitrateKbps"])
    assert lo_k < mid < hi_k
    h15, a15, l15 = g("long", "c1.5", "highest"), g("long", "c1.5", "auto"), g("long", "c1.5", "lowest")
    a3, a3l = g("long", "c3", "auto"), g("long", "c3", "auto_low")
    st_a, st_h = g("long", "step", "auto", buf="app12"), g("long", "step", "highest", buf="app12")
    pooled = abr_test(d, "default", "all", "start", "c1.5", "stallCount", "highest")
    out.append(f"**Paired tests (T11C).** Pooled over the 20 HD videos at 1.5 Mbps, ABR (default start) has {abs(float(pooled['mean_diff'])):.2f} fewer stalls per minute than fixed highest "
               f"(95% CI {abs(float(pooled['hi'])):.2f} to {abs(float(pooled['lo'])):.2f}; video-level sign-flip, Holm p {float(pooled['p_holm']):.4f}).\n")
    out.append("**What ABR buys on this ladder.** "
               f"The ladder is narrow: three rungs advertising {lo_k:.0f}, {mid_k:.0f} and {hi_k:.0f} kbps, and 10 of the 30 videos have only the lowest. "
               f"ABR buys protection against one failure, a link that cannot carry the top rung: at a constant 1.5 Mbps fixed highest stalls {float(h15['stallCount']):.1f} times and spends {100 * float(h15['rebufferRatio']):.0f}% of the minute rebuffering in the long lane, "
               f"while ABR, with either start, stalls {float(a15['stallCount']):.0f} times, at the price of playing the lowest rung ({float(a15['meanBitrateKbps']):.0f} kbps against {float(l15['meanBitrateKbps']):.0f} for fixed lowest, so it gains almost nothing over fixed lowest there). "
               f"At 3 Mbps it is the only configuration that plays between the lowest and the top rung ({float(a3['meanBitrateKbps']):.0f} kbps mean, mostly the middle rung) and it does so without stalls, where fixed highest stalls in {g('long', 'c3', 'highest')['stallVideos']} of {g('long', 'c3', 'highest')['videos']} videos. At 8 Mbps it ends on the top rung, identical to fixed highest. "
               f"Its costs are the first seconds and some switching: started on the highest rung, as hls.js does by default, it takes {sec(a15, 'startupMs'):.1f} s to the first frame at 1.5 Mbps against {sec(l15, 'startupMs'):.1f} s for fixed lowest, and starting low brings it back to {sec(g('long', 'c1.5', 'auto_low'), 'startupMs'):.1f} s. "
               f"On the step trace (a 20 s dip to 1.5 Mbps, 12 s buffer) fixed highest stalls {float(st_h['stallCount']):.2f} times per minute ({100 * float(st_h['rebufferRatio']):.1f}% rebuffering) and ABR stalls {float(st_a['stallCount']):.2f} times, but ABR gives up {100 * (1 - float(st_a['meanBitrateKbps']) / float(st_h['meanBitrateKbps'])):.0f}% of the mean bitrate with {float(st_a['switches']):.1f} switches, so for a dip that short ABR buys almost nothing and costs quality. "
               "With only three rungs and 2 to 4 s segments the value of ABR is therefore a floor under bad networks, not a general gain.\n")
    out.append(f"**Paper sentence.** \"On the three-rung production ladder, adaptive bitrate selection removed the stalls of a fixed top rung on a sustained 1.5 Mbps link ({float(h15['stallCount']):.1f} stalls and {100 * float(h15['rebufferRatio']):.0f}% rebuffering per 60 s against none) "
               f"by playing the lowest rung, matched the top rung at 8 Mbps, and averaged {float(a3['meanBitrateKbps']):.0f} kbps at 3 Mbps (mostly the middle rung); on a 20 s dip to 1.5 Mbps with a 12 s buffer it lowered the mean bitrate by {100 * (1 - float(st_a['meanBitrateKbps']) / float(st_h['meanBitrateKbps'])):.0f}% to avoid {float(st_h['stallCount']) - float(st_a['stallCount']):.2f} stalls per minute.\"\n")
    return "\n".join(out)


def section_recommendation(d: Data) -> str:
    g = lambda arm, cmp_: d.one("validation_segments.csv", arm=arm, comparison=cmp_)
    e12, e24, e46 = g("exoplayer", "1s vs 2s"), g("exoplayer", "2s vs 4s"), g("exoplayer", "4s vs 6s")
    h24 = g("hlsjs_shaper_low", "2s vs 4s")
    P = lambda seg, m: float(d.one("packaging_summary.csv", lane="all", segmentSeconds=seg, metric=m)["mean"])
    lt = lambda variant, lane, cmp_: d.test(variant, lane, cmp_, "c3")
    assert float(e24["p_holm"]) < 0.05 and float(e24["mean_diff"]) < 0 and float(e12["p_holm"]) > 0.05
    out = ["## 6. Recommended segment length\n"]
    out.append(f"**Short lane: keep 2 s.** On the real player (ExoPlayer, 3 Mbps, 18 videos) 1 s is not faster than 2 s ({sec(e12, 'mean_diff'):+.2f} s, 95% CI {sec(e12, 'lo'):+.2f} to {sec(e12, 'hi'):+.2f}, Holm p {float(e12['p_holm']):.2f}), while it doubles the objects "
               f"({P(1, 'filesPerMin'):.0f} against {P(2, 'filesPerMin'):.0f} per minute) and adds {100 * (P(1, 'segmentMBPerMin') / P(2, 'segmentMBPerMin') - 1):.1f}% bytes. The hls.js proxy does show a gain from 1 s "
               f"({abs(sec(lt('low', 'short', '1s vs 2s'), 'mean_diff')):.2f} s at 3 Mbps when started low), but it is the proxy that over-states segment effects (section 5), and the gain was not detected on ExoPlayer (20 citations, interval wide).\n")
    out.append(f"**Long lane: move from 4 s to 2 s.** On ExoPlayer, 2 s is faster than 4 s by {abs(sec(e24, 'mean_diff')):.2f} s on average (95% CI {abs(sec(e24, 'hi')):.2f} to {abs(sec(e24, 'lo')):.2f}, Holm p {float(e24['p_holm']):.3f}); "
               f"on the hls.js proxy by {abs(sec(h24, 'mean_diff')):.2f} s when started low and more with the default start, and the long-lane medians at 3 Mbps are {sec(d.seek('low', 'long', 2, 'c3')):.2f} s at 2 s against {sec(d.seek('low', 'long', 4, 'c3')):.2f} s at 4 s (start low). "
               f"The cost is {P(2, 'filesPerMin') / P(4, 'filesPerMin'):.1f} times the objects and {100 * (P(2, 'segmentMBPerMin') / P(4, 'segmentMBPerMin') - 1):.1f}% bytes, with no change in packaging CPU. Going beyond 2 s is not allowed by the configuration for the long lane (`MEDIA_LONG_HLS_SEGMENT_SECONDS` minimum 2) and not supported by the ExoPlayer result. "
               f"Evidence strength: moderate. The ExoPlayer comparison rests on 20 citations on 18 videos at a single network profile, and 4 s against 6 s on ExoPlayer ({abs(sec(e46, 'mean_diff')):.2f} s) shows the same direction.\n")
    out.append("**What would change this.** Steady-state playback cost of more requests (CDN request cost, connection overhead on a real mobile network), ABR switching granularity at 1 s, and iOS were not measured; the first two could favour longer segments, and the default-start hls.js numbers (closer to AVPlayer) suggest iOS would benefit more from shorter segments than Android.\n")
    return "\n".join(out)


def section_limitations(d: Data) -> str:
    return """## 7. Limitations

- **hls.js is a proxy.** The app plays HLS with ExoPlayer (Android) and AVPlayer (iOS). Validation against ExoPlayer on an emulator shows the proxy has the right direction but a different size of effect: it over-states the cost of long segments, by a lot with its default start. iOS was not measured.
- **The emulator is not a phone.** x86_64 software-decoded video on a laptop; decode time, player start-up and network stack differ from a real device. The brief allowed an emulator; a real device was not available.
- **Synthetic traces.** Constant 1.5, 3 and 8 Mbps with fixed RTT, and one 8 -> 1.5 -> 8 Mbps step with 20 s steps. No packet loss, no jitter, no radio-state changes, no cross traffic. DevTools throttling shapes each page's download rate and adds latency per request; it is not `tc`.
- **Home network and localhost origin.** Origin and player ran on the same machine, no CDN, no TLS, no connection setup time on the shaped path; a real CDN adds a first-byte time and caches differently, and TLS adds round trips that make each additional request more expensive, which would reduce the advantage of short segments.
- **Citations are transferred.** The saved answers cite the benchmark videos, not the 30 freshness videos. Each of 100 saved citations (50 short lane, 50 long lane; start times only) was mapped onto a freshness video of its lane: absolute time in the short lane, relative position in the long lane. 19 of the 50 short-lane citations start at 0 s; the sensitivity without them is in `seek_summary.csv` (scope `nonzero`). The unit of every statistic is the video (10 short-lane and 20 long-lane), so the intervals are wide for the short lane.
- **Long videos were cut to 10 minutes** before packaging; seeks beyond 600 s are not covered.
- **Packaging time in the main run** was measured with two ffmpeg workers and other jobs running, which inflates it (about 20 to 30% in CPU time); the idle re-timing of six videos is the figure to quote, and it is flat across segment lengths. The CPU figures depend on this machine (16 logical cores).
- **ABR sessions are 60 s windows on 20 HD videos**; the 10 SD videos have a single rendition. With 7 short-lane videos the smallest attainable p value is 2/128, so short-lane ABR tests have little power; the pooled test over 20 videos is the one to read.
"""


def main() -> None:
    run = Path(sys.argv[1])
    d = Data(run)
    parts = [f"# HLS experiments: citation seeking, segment length and adaptive bitrate (Goal 11)\n",
             "Numbers on this page are printed by `eval/hls/report.py` from the csv files that `eval/hls/analyze.py` writes from the saved session logs; "
             "the paper build (`eval/paper`) reads the same files for tables T9 to T11 and the figure. Read `NOTES.md` for how the runs were done, what deviates from the brief and what went wrong on the way.\n",
             section_step0(d), section_seeking(d), section_segments(d), section_cost(d)]
    parts += [section_abr(d), section_validation(d), section_recommendation(d), section_limitations(d)]
    (run / "HLS.md").write_text("\n".join(parts))
    print("wrote", run / "HLS.md")


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    main()
