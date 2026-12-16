"""Tables added with Goal 11 (HLS): T9 (citation seeking by lane and network profile), T10, T10B, T10C (segment-length trade-off),
T11, T11B and T11C (adaptive bitrate quality of experience)."""
from __future__ import annotations

import paperlib as P
from paperlib import CI, NA, Lab, Num, Table, derived, use

PROFILES = [("c1.5", "1.5 Mbps, 150 ms"), ("c3", "3 Mbps, 100 ms"), ("c8", "8 Mbps, 50 ms"), ("step", "8, 1.5, 8 Mbps")]
VARIANT_LABEL = {"first": "hls.js default start (first rendition listed: the highest)", "low": "start on the lowest rendition (as ExoPlayer did on the emulator)"}
LANE_LABEL = {"short": "short lane (2 s segments, 10 videos)", "long": "long lane (4 s segments, 20 videos)"}
LANE_SEG = {"short": 2, "long": 4}
SEGS = [1, 2, 4, 6]
CONFIG_LABEL = {"auto": "ABR, starts high", "auto_low": "ABR, starts low", "lowest": "fixed lowest", "highest": "fixed highest"}


def _div(n: Num, run: str, by: float, digits: int) -> Num:
    return derived(n.value / by, f"{n.src} / {by:g}", run, digits)


def _ci(row, v: str, lo: str, hi: str, by: float = 1.0, digits: int = 2, bold: bool = False) -> CI:
    run = row.rows.run.rel
    a, b, c = row.n(v, digits), row.n(lo, digits), row.n(hi, digits)
    if by != 1.0:
        a, b, c = _div(a, run, by, digits), _div(b, run, by, digits), _div(c, run, by, digits)
    return CI(a, b, c, bold, digits, digits)


def _v(row, col: str, by: float = 1.0, digits: int = 2) -> Num:
    n = row.n(col, digits)
    return _div(n, row.rows.run.rel, by, digits) if by != 1.0 else n


def _p(row, col: str = "p_holm") -> Num:
    return row.n(col, 4)


def _cmp(c: str) -> str:
    return c.replace("1s", "1 s").replace("2s", "2 s").replace("4s", "4 s")


# ------------------------------------------------------------------------------------------------------------------------------ T9
def t9_seeking(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    ss = run.csv("seek_summary.csv")
    cols = ["Lane, network", "Default start: median [95\\% CI]", "p95", "max", "Start low: median [95\\% CI]", "p95", "max", "KB per seek, default (median)", "KB per seek, start low", "Largest $|$offset$|$ (ms)"]
    nc = {l: use(reg, f"T9.n.{l}", ss.one(variant="first", lane=l, segmentSeconds=LANE_SEG[l], profile="c3", mode="exact", metric="seekToFrameMs").n("citations", 0), 0) for l in ("short", "long")}
    fails = use(reg, "T9.failed", derived(sum(float(r["failedSessions"]) for r in ss.rows if r["metric"] == "seekToFrameMs" and r["mode"] == "exact" and r["lane"] in ("short", "long")
                                              and int(r["segmentSeconds"]) == LANE_SEG[r["lane"]] and r["variant"] in ("first", "low")), f"{run.rel}/seek_summary.csv sum of failedSessions (exact, production segment length)", run.rel, 0), 0)
    note = (rf"Time in seconds from the seek call to the first frame shown at the cited moment, for an exact seek (the app sets \texttt{{player.currentTime}} to the cited start). {nc['short']} short-lane and {nc['long']} long-lane citations "
            r"from saved answers, each mapped onto a freshness video of its lane and opened at the lane's production segment length, once per network profile (two repeats, averaged). Median, 95th percentile and maximum of the per-citation values; "
            r"the interval resamples whole videos (2\,000 resamples). \emph{Default start}: hls.js starts on the first rendition the master lists, which production writes highest first (AVPlayer does the same); "
            r"\emph{start low}: starts on the lowest rendition, which matched ExoPlayer on the emulator (Table~\ref{tab:t11v}). Bytes per seek: bytes of the requests the seek caused that finished before the frame. "
            r"The last column is the largest distance between the shown frame and the cited moment (one frame is 40 ms). The step trace drops from 8 to 1.5 Mbps 10 s into the session and the citation is tapped 1 s later, in a session that has been playing since 0 s: most short-lane seeks then land inside the forward buffer (0 KB), so the short-lane step rows are close to zero for reasons unrelated to the network. "
            rf"Network shaped with Chrome DevTools throttling; hls.js is a proxy for the app's player. Sessions that never showed the frame within 60 s: {fails}. Source: hls \texttt{{seek\_summary.csv}}.")
    t = Table("T9", "Citation seeking: time from the seek to the cited frame, by lane and network profile.", cols, "lccccccccc", reg, note, wide=True)
    for lane in ("short", "long"):
        t.span(LANE_LABEL[lane])
        for prof, plabel in PROFILES:
            seg = LANE_SEG[lane]
            f = ss.one(variant="first", lane=lane, segmentSeconds=seg, profile=prof, mode="exact", metric="seekToFrameMs")
            l = ss.one(variant="low", lane=lane, segmentSeconds=seg, profile=prof, mode="exact", metric="seekToFrameMs")
            bf = ss.one(variant="first", lane=lane, segmentSeconds=seg, profile=prof, mode="exact", metric="bytesPerSeek")
            bl = ss.one(variant="low", lane=lane, segmentSeconds=seg, profile=prof, mode="exact", metric="bytesPerSeek")
            of = ss.one(variant="first", lane=lane, segmentSeconds=seg, profile=prof, mode="exact", metric="seekOffsetAbsSec")
            t.add_row(f"{lane}.{prof}", [Lab(plabel), _ci(f, "median", "median_lo", "median_hi", 1000), _v(f, "p95", 1000), _v(f, "max", 1000),
                                         _ci(l, "median", "median_lo", "median_hi", 1000), _v(l, "p95", 1000), _v(l, "max", 1000),
                                         _v(bf, "median", 1000, 0), _v(bl, "median", 1000, 0), _v(of, "max", 0.001, 0)])
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T10
def t10_segment_tradeoff(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    ss = run.csv("seek_summary.csv")
    cols = ["Segment length", "Offset if the client seeks to the segment start: median (s)", "p95 (s)"] + [f"Time to cited frame, {p} (s)" for _, p in PROFILES]
    n = use(reg, "T10.n", ss.one(variant="first", lane="all", segmentSeconds=2, profile="c3", mode="exact", metric="seekToFrameMs").n("citations", 0), 0)
    note = (rf"{n} citations on 30 videos, every citation opened at every segment length (same ladder and encoder settings; only the keyframe interval and the segment length change). Time to the cited frame is the median over citations of the seconds from the "
            r"seek call to the frame shown at the cited moment, exact seek (what the app does). The offset columns are for a client that seeks to the start of the segment holding the cited moment: the shown frame is that many seconds before the cited start "
            r"(median and 95th percentile of the absolute offset over citations, measured at 8 Mbps; it does not depend on the network). The step column is a warm-session case: its medians do not fall with shorter segments because most seeks land in the buffer, while the paired differences in Table~\ref{tab:t10b} do. Intervals and the paired tests are in Table~\ref{tab:t10b}. Source: hls \texttt{seek\_summary.csv}.")
    t = Table("T10", "Segment length trade-off: seek offset and time to the cited frame at 1, 2, 4 and 6 s segments.", cols, "lcccccc", reg, note, wide=True)
    for variant in ("first", "low"):
        t.span(VARIANT_LABEL[variant])
        for seg in SEGS:
            off = ss.one(variant=variant, lane="all", segmentSeconds=seg, profile="c8", mode="segstart", metric="seekOffsetAbsSec")
            cells = [Lab(f"{seg} s"), _v(off, "median"), _v(off, "p95")]
            for prof, _ in PROFILES:
                r = ss.one(variant=variant, lane="all", segmentSeconds=seg, profile=prof, mode="exact", metric="seekToFrameMs")
                cells.append(_ci(r, "median", "median_lo", "median_hi", 1000))
            t.add_row(f"{variant}.{seg}", cells)
    return t


def t10b_tests(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    st = run.csv("segment_tests.csv")
    cols = ["Comparison", "Network", "Time diff (s) [95\\% CI]", "Videos faster / slower", "$p$, video", "Holm $p$", "Bytes diff (KB) [95\\% CI]", "Holm $p$"]
    note = (r"Paired by citation, with the video as the unit: difference in the median-free per-citation value, shorter segment minus longer (negative: the shorter segment is faster). Interval: bootstrap resampling whole videos. $p$: sign-flip permutation "
            r"test that flips the sign of each whole video's paired difference (10\,000 Monte Carlo draws, 30 videos), Holm-adjusted over the eight comparisons of the same start policy (two comparisons, four networks). \textbf{Bold}: Holm $p<0.05$. "
            r"Source: hls \texttt{segment\_tests.csv}.")
    t = Table("T10B", "Segment length: paired tests of 1 s against 2 s and of 2 s against 4 s on the time to the cited frame and the bytes per seek.", cols, "llcccccc", reg, note, wide=True)
    for variant in ("first", "low"):
        t.span(VARIANT_LABEL[variant])
        for cmp_ in ("1s vs 2s", "2s vs 4s"):
            for prof, plabel in PROFILES:
                a = st.one(variant=variant, scope="all", metric="seekToFrameMs", mode="exact", comparison=cmp_, profile=prof)
                b = st.one(variant=variant, scope="all", metric="bytesPerSeek", mode="exact", comparison=cmp_, profile=prof)
                sig = float(a.raw("p_holm")) < 0.05
                sigb = float(b.raw("p_holm")) < 0.05
                t.add_row(f"{variant}.{cmp_}.{prof}", [Lab(_cmp(cmp_)), Lab(plabel),
                                                       _ci(a, "mean_diff", "lo", "hi", 1000, 2, sig),
                                                       Lab(f"{int(float(a.raw('videos_lower')))} / {int(float(a.raw('videos_higher')))}"), _p(a, "p"), _p(a), _ci(b, "mean_diff", "lo", "hi", 1000, 0, sigb), _p(b)])
    return t


def t10c_cost(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    pk = run.csv("packaging_summary.csv")
    st = run.csv("start_summary.csv")
    tests = run.csv("segment_tests.csv")
    cols = ["Segment length", "Startup, default start, 3 Mbps (s)", "Startup, start low (s)", "Files per 10 min of video", "Playlist KB per 10 min", "Segment MB per minute", "Packaging CPU s per video minute"]
    note = (r"Startup delay: seconds from the tap to the first frame at position 0, median over the 30 videos (two repeats averaged). Files, playlist bytes, segment bytes and packaging time per video minute are the mean over 30 videos of the packaged excerpt "
            r"(long videos were cut to their first 10 minutes) with the 3 renditions of an HD source and 1 of an SD source, as production would write them; the interval resamples videos. Packaging CPU seconds (user plus system time of ffmpeg, alone on the machine "
            r"or not) do not depend on what else ran; wall-clock times are in the CSV. The last rows are paired differences (shorter minus longer segment) over the 30 videos with sign-flip $p$ (Holm over the two comparisons). Source: hls \texttt{packaging\_summary.csv}, \texttt{start\_summary.csv}, \texttt{segment\_tests.csv}.")
    t = Table("T10C", "Segment length cost: startup delay, number of files, playlist size and packaging time.", cols, "lcccccc", reg, note, wide=True)
    for seg in SEGS:
        sf = st.one(variant="first", lane="all", segmentSeconds=seg, profile="c3", metric="startupMs")
        sl = st.one(variant="low", lane="all", segmentSeconds=seg, profile="c3", metric="startupMs")
        f, p, m, c = (pk.one(lane="all", segmentSeconds=seg, metric=x) for x in ("filesPerMin", "playlistKBPerMin", "segmentMBPerMin", "packagingCpuSPerMin"))
        t.add_row(str(seg), [Lab(f"{seg} s"), _v(sf, "median", 1000), _v(sl, "median", 1000), _v(f, "mean", 0.1, 0), _v(p, "mean", 0.1, 1), _v(m, "mean", 1, 2), _ci(c, "mean", "mean_lo", "mean_hi", 1, 1)])
    for cmp_ in ("1s vs 2s", "2s vs 4s"):
        cells = [Lab(_cmp(cmp_) + ", paired")]
        for sel in ({"variant": "first", "metric": "startupMs", "mode": "start", "profile": "c3"}, {"variant": "low", "metric": "startupMs", "mode": "start", "profile": "c3"}):
            r = tests.one(scope="all", comparison=cmp_, **sel)
            cells.append(_ci(r, "mean_diff", "lo", "hi", 1000, 2, float(r.raw("p_holm")) < 0.05))
        for metric, by, d in (("filesPerMin", 0.1, 0), ("playlistKBPerMin", 0.1, 1), ("segmentMBPerMin", 1.0, 2), ("packagingCpuSPerMin", 1.0, 1)):
            r = tests.one(scope="all", comparison=cmp_, metric=metric, mode="package")
            cells.append(_ci(r, "mean_diff", "lo", "hi", by, d, float(r.raw("p_holm")) < 0.05))
        t.add_row("t." + cmp_, cells)
    return t


# ------------------------------------------------------------------------------------------------------------------------------ T11
def _abr_table(reg, runs, tid: str, caption: str, buffer: str) -> Table:
    run = runs["hls"]
    ab = run.csv("abr_summary.csv")
    cols = ["Network, configuration", "Startup (s)", "Stalls", "Rebuffer (\\%)", "Mean kbps", "Switches", "Startup (s)", "Stalls", "Rebuffer (\\%)", "Mean kbps", "Switches"]
    nv = {l: use(reg, f"{tid}.n.{l}", ab.one(buffer=buffer, lane=l, **{"from": "start"}, profile="c3", config="auto").n("videos", 0), 0) for l in ("short", "long")}
    note = (rf"60 s of playback in headless Chrome with hls.js, once from the start of the video (left block) and once from a citation (right block), on the HD videos only ({nv['short']} of the short lane, {nv['long']} of the long lane; the 720$\times$576 videos "
            r"have a single 360p rendition, so there is nothing to choose). Configurations: ABR with hls.js's default start (first listed rendition, the highest), ABR starting on the lowest rendition, the lowest rendition fixed, the highest fixed. "
            + (r"Forward buffer 30 s (hls.js default). " if buffer == "default" else r"Forward buffer 12 s, the app's own setting for the reel in view. ")
            + r"Means over videos. Stalls: playback stops for lack of data after the first frame; rebuffer: stalled time over the window after the first frame; mean kbps: the played fragments' advertised bandwidth weighted by seconds played. "
            r"Intervals and paired tests are in the CSV and in Table~\ref{tab:t11c}. Source: hls \texttt{abr\_summary.csv}.")
    t = Table(tid, caption, cols, "l" + "c" * 10, reg, note, wide=True)
    for lane in ("short", "long"):
        t.span(LANE_LABEL[lane])
        for prof, plabel in PROFILES:
            for cfg in ("auto", "auto_low", "lowest", "highest"):
                cells = [Lab(f"{plabel}: {CONFIG_LABEL[cfg]}")]
                for frm in ("start", "citation"):
                    r = ab.one(buffer=buffer, lane=lane, profile=prof, config=cfg, **{"from": frm})
                    cells += [_v(r, "startupMs", 1000, 2), _v(r, "stallCount", 1, 2), _v(r, "rebufferRatio", 0.01, 1), _v(r, "meanBitrateKbps", 1, 0), _v(r, "switches", 1, 1)]
                t.add_row(f"{lane}.{prof}.{cfg}", cells)
    return t


def t11_abr(reg, runs):
    return _abr_table(reg, runs, "T11", "Adaptive bitrate quality of experience, 60 s of playback, hls.js default forward buffer (30 s).", "default")


def t11b_abr_app_buffer(reg, runs):
    return _abr_table(reg, runs, "T11B", "Adaptive bitrate quality of experience with the app's 12 s forward buffer.", "app12")


def t11c_abr_tests(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    st = run.csv("abr_tests.csv")
    cols = ["Lane, network, start", "ABR against", "Startup diff (s) [95\\% CI]", "Holm $p$", "Rebuffer diff (points) [95\\% CI]", "Holm $p$", "Mean kbps diff [95\\% CI]", "Holm $p$"]
    sh = st.one(buffer="default", lane="short", metric="startupMs", **{"from": "start"}, profile="c3", comparison="auto vs lowest")
    lg = st.one(buffer="default", lane="long", metric="startupMs", **{"from": "start"}, profile="c3", comparison="auto vs lowest")
    ns, nl, mp = use(reg, "T11C.n.short", sh.n("videos", 0), 0), use(reg, "T11C.n.long", lg.n("videos", 0), 0), use(reg, "T11C.minp.short", sh.n("min_p", 4), 4)
    note = (r"ABR (hls.js default start) minus the other configuration, paired by video, 60 s from the start of the video and from a citation, forward buffer 30 s. Interval: bootstrap resampling videos. $p$: sign-flip test flipping whole videos "
            rf"(exact when at most 16 videos differ), Holm-adjusted over the three comparisons of the same lane, network, start and metric. {ns} short-lane and {nl} long-lane videos are compared; with {ns} videos the smallest attainable $p$ before Holm is {mp}. "
            r"\textbf{Bold}: Holm $p<0.05$. Source: hls \texttt{abr\_tests.csv}.")
    t = Table("T11C", "ABR against fixed renditions and against a low start: paired differences by video.", cols, "llcccccc", reg, note, wide=True)
    for lane in ("short", "long"):
        t.span(LANE_LABEL[lane])
        for frm, flabel in (("start", "from start"), ("citation", "from a citation")):
            for prof, plabel in PROFILES:
                for other in ("lowest", "highest", "auto_low"):
                    rows = {m: st.one(buffer="default", lane=lane, metric=m, **{"from": frm}, profile=prof, comparison=f"auto vs {other}") for m in ("startupMs", "rebufferRatio", "meanBitrateKbps")}
                    cells = [Lab(f"{plabel}, {flabel}"), Lab(CONFIG_LABEL[other])]
                    for m, by, d in (("startupMs", 1000, 2), ("rebufferRatio", 0.01, 1), ("meanBitrateKbps", 1, 0)):
                        r = rows[m]
                        cells += [_ci(r, "mean_diff", "lo", "hi", by, d, float(r.raw("p_holm")) < 0.05), _p(r)]
                    t.add_row(f"{lane}.{frm}.{prof}.{other}", cells)
    return t


# ----------------------------------------------------------------------------------------------------------------- validation
def t11v_validation(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    g = run.csv("validation_gap.csv")
    cols = ["Segment length", "Citations", "ExoPlayer median (s)", "hls.js default start (s)", "Ratio", "hls.js, start low (s)", "Ratio", "hls.js with DevTools throttling (s)", "Ratio"]
    note = (r"The same citations opened in ExoPlayer (Media3 1.8.0, the version inside the app's expo-video) on an Android 14 emulator with a real touch on a button, and in hls.js in headless Chrome, all through the same constant shaper "
            r"(3 Mbps, 100 ms) except the last column, which uses Chrome DevTools throttling at the same rate and latency, as the main runs do. Tap to the first frame at the cited moment, median over citations; ratio: median of the "
            r"per-citation ratio hls.js over ExoPlayer. Source: hls \texttt{validation\_gap.csv}.")
    t = Table("T11V", "Validation of the proxy: tap to the cited frame in ExoPlayer on an emulator and in hls.js.", cols, "lcccccccc", reg, note, wide=True)
    for seg in ("all", 1, 2, 4, 6):
        try:
            a = {arm: g.one(segmentSeconds=seg, arm=arm) for arm in ("hlsjs_shaper", "hlsjs_shaper_low", "hlsjs_cdp")}
        except P.BuildError:  # a segment length the validation did not cover
            continue
        t.add_row(str(seg), [Lab("all" if seg == "all" else f"{seg} s"), a["hlsjs_shaper"].n("n", 0), _v(a["hlsjs_shaper"], "exoplayer_median", 1000), _v(a["hlsjs_shaper"], "arm_median", 1000), _v(a["hlsjs_shaper"], "median_ratio", 1, 2),
                             _v(a["hlsjs_shaper_low"], "arm_median", 1000), _v(a["hlsjs_shaper_low"], "median_ratio", 1, 2), _v(a["hlsjs_cdp"], "arm_median", 1000), _v(a["hlsjs_cdp"], "median_ratio", 1, 2)])
    return t


def t11w_validation_segments(reg: P.Registry, runs: dict) -> Table:
    run = runs["hls"]
    st = run.csv("validation_segments.csv")
    arms = [("exoplayer", "ExoPlayer on the Android emulator"), ("hlsjs_shaper_low", "hls.js, start on the lowest rendition"), ("hlsjs_shaper", "hls.js, default start"), ("hlsjs_cdp", "hls.js, default start, DevTools throttling")]
    cols = ["Segment length", "Time diff (s) [95\\% CI]", "Videos faster / slower", "$p$, video", "Holm $p$"]
    n = use(reg, "T11W.n", st.one(arm="exoplayer", comparison="2s vs 4s").n("videos", 0), 0)
    note = (rf"The segment-length effect on the validation citations ({n} videos, 3 Mbps, 100 ms, two repetitions averaged), measured from the tap to the first frame at the cited moment. Difference between the shorter and the longer segment "
            r"(negative: the shorter segment is faster), paired by video; interval: bootstrap over videos; $p$: sign-flip test over whole videos (10\,000 draws), Holm-adjusted over the three comparisons of a player. \textbf{Bold}: Holm $p<0.05$. "
            r"Source: hls \texttt{validation\_segments.csv}.")
    t = Table("T11W", "Segment length on the real player: ExoPlayer against the hls.js proxy.", cols, "lcccc", reg, note, wide=False)
    for arm, label in arms:
        t.span(label)
        for cmp_ in ("1s vs 2s", "2s vs 4s", "4s vs 6s"):
            r = st.one(arm=arm, comparison=cmp_)
            sig = float(r.raw("p_holm")) < 0.05
            t.add_row(f"{arm}.{cmp_}", [Lab(_cmp(cmp_)), _ci(r, "mean_diff", "lo", "hi", 1000, 2, sig),
                                        Lab(f"{int(float(r.raw('videos_lower')))} / {int(float(r.raw('videos_higher')))}"), _p(r, "p"), _p(r)])
    return t
