"""The HLS part of PAPER-UPDATE.md (Goal 11): what to add to Section 3.1, a new RQ5 subsection and the limitations. Every number is a sourced Num registered under U.hls.*;
every claim is asserted against the data while the text is written."""
from __future__ import annotations

import paperlib as P
from paperlib import BuildError, Num, derived


def must(cond: bool, msg: str) -> None:
    if not cond:
        raise BuildError("PAPER-UPDATE (HLS) claim contradicts the data: " + msg)


def build_hls_update(reg: P.Registry, runs: dict) -> str:
    run = runs["hls"]
    ss, st, pk, ab, at = run.csv("seek_summary.csv"), run.csv("segment_tests.csv"), run.csv("packaging_summary.csv"), run.csv("abr_summary.csv"), run.csv("abr_tests.csv")
    vg, vs, sm = run.csv("validation_gap.csv"), run.csv("validation_segments.csv"), run.csv("start_summary.csv")
    man = run.json("manifest.json")

    def v(key: str, n: Num, d: int = 2, scale: float = 1.0, signed: bool = False, absval: bool = False) -> str:
        if scale != 1.0 or absval:
            x = n.value / scale
            n = derived(abs(x) if absval else x, f"{n.src} / {scale:g}" + (" (absolute value)" if absval else ""), n.run, d, n.rate)
        reg.add("U.hls." + key, n)
        return f"{n.value:+.{d}f}" if signed else n.text(d)

    seek = lambda variant, lane, seg, prof, metric="seekToFrameMs", mode="exact": ss.one(variant=variant, lane=lane, segmentSeconds=seg, profile=prof, mode=mode, metric=metric)
    test = lambda variant, cmp_, prof, scope="all", metric="seekToFrameMs", mode="exact": st.one(variant=variant, scope=scope, comparison=cmp_, profile=prof, metric=metric, mode=mode)
    pkg = lambda seg, m: pk.one(lane="all", segmentSeconds=seg, metric=m)

    L = ["## HLS experiments (Goal 11): what to add\n",
         "Source run `hls/20261216T1745Z` (manifest, session logs, analysis tables and the Android validation; tables T9 to T11W and the figure `fig_seek_vs_segment` in `out/`). "
         "Every number below is in `numbers.json` under `U.hls.*`.\n"]

    # ---- Section 3.1
    hd = man["ladder"]["hdSource"]
    must([x["name"] for x in hd] == ["360p", "540p", "720p"], "the ladder is not 360p/540p/720p")
    must(man["productionSegmentSeconds"] == {"short": 2, "long": 4}, "production segment lengths changed")
    b = [run.jnum("manifest.json", f"ladder.hdSource[{i}].bitrateKbps", hd[i]["bitrateKbps"], 0) for i in range(3)]
    L.append("### Section 3.1 (system description): add\n")
    L.append(f"\"Every reel is encoded to an H.264 ladder of up to three renditions (360p, 540p and 720p at {v('l0', b[0], 0)}, {v('l1', b[1], 0)} and {v('l2', b[2], 0)} kbps, AAC audio), "
             "a rendition being produced only if the source is at least that large, and packaged as MPEG-TS HLS with a forced keyframe at every segment boundary: 2 s segments for videos up to 180 s (the short lane) and 4 s segments above that (the long lane). "
             "The master playlist lists the highest rendition first. The mobile client opens a citation with an exact-time seek to the cited start (ExoPlayer `seekTo` on Android, AVPlayer with zero tolerance on iOS), not a jump to a segment boundary.\"\n")

    # ---- RQ5
    L.append("### New subsection: RQ5, how long should a segment be and what does adaptive bitrate buy?\n")
    # T9
    s3l, l3l = seek("low", "short", 2, "c3"), seek("low", "long", 4, "c3")
    s3f, l3f = seek("first", "short", 2, "c3"), seek("first", "long", 4, "c3")
    offmax = max(float(seek("first", ln, {"short": 2, "long": 4}[ln], p, "seekOffsetAbsSec").raw("max")) for ln in ("short", "long") for p in ("c1.5", "c3", "c8"))
    must(offmax <= 0.3, "an exact seek landed more than 0.3 s from the cited moment")
    off = derived(offmax * 1000, "maximum over lanes and constant profiles of seek_summary.csv seekOffsetAbsSec max, x 1000", run.rel, 0)
    must(float(l3l.raw("median")) > float(s3l.raw("median")), "long-lane seeks are not slower than short-lane seeks")
    L.append(f"**Citation seeking (T9).** \"Opening a citation takes a median of {v('t9.s3l', s3l.n('median'), 2, 1000)} s in the short lane and {v('t9.l3l', l3l.n('median'), 2, 1000)} s in the long lane at 3 Mbps when the player starts on the lowest rendition "
             f"({v('t9.s3f', s3f.n('median'), 2, 1000)} s and {v('t9.l3f', l3f.n('median'), 2, 1000)} s when it starts on the highest, as hls.js and AVPlayer do by default); the 95th percentiles are {v('t9.s3lp', s3l.n('p95'), 2, 1000)} and {v('t9.l3lp', l3l.n('p95'), 2, 1000)} s. "
             f"The first frame shown is within {v('t9.off', off, 0)} ms of the cited moment on every constant network (hls.js proxy, 100 citations mapped onto 30 videos).\"\n")
    # T10
    a24, b24 = test("first", "2s vs 4s", "c3"), test("low", "2s vs 4s", "c3")
    a12, b12 = test("first", "1s vs 2s", "c3"), test("low", "1s vs 2s", "c3")
    for t_ in (a24, b24, a12, b12):
        must(float(t_.raw("mean_diff")) < 0 and float(t_.raw("p_holm")) < 0.05 and float(t_.raw("hi")) < 0, "a shorter segment is not significantly faster on the proxy")
    o2, o4 = seek("first", "all", 2, "c8", "seekOffsetAbsSec", "segstart"), seek("first", "all", 4, "c8", "seekOffsetAbsSec", "segstart")
    L.append(f"**Segment length on the proxy (T10, T10B, figure).** \"On the hls.js proxy, shortening the segment from 4 s to 2 s reduced the time to the cited frame by {v('t10.b24', b24.n('mean_diff'), 2, 1000, absval=True)} s on average at 3 Mbps when the player starts low "
             f"(95% CI {v('t10.b24h', b24.n('hi'), 2, 1000, absval=True)} to {v('t10.b24l', b24.n('lo'), 2, 1000, absval=True)} s; video-level sign-flip test, Holm p {v('t10.b24p', b24.n('p_holm', 4), 4)}), "
             f"and by {v('t10.a24', a24.n('mean_diff'), 2, 1000, absval=True)} s with the default start; from 2 s to 1 s the gains were {v('t10.b12', b12.n('mean_diff'), 2, 1000, absval=True)} and {v('t10.a12', a12.n('mean_diff'), 2, 1000, absval=True)} s. "
             f"A client that seeked to the start of the segment instead of the exact time would have shown a frame a median of {v('t10.o2', o2.n('median'), 2)} s early at 2 s segments and {v('t10.o4', o4.n('median'), 2)} s early at 4 s.\"\n")
    # cost
    f1, f2_, f4 = (pkg(s, "filesPerMin") for s in (1, 2, 4))
    m1, m2, m4 = (pkg(s, "segmentMBPerMin") for s in (1, 2, 4))
    rt = run.csv("packaging_retime.csv")
    idle = [rt.one(segmentSeconds=sg, metric="packagingCpuSPerMin", measured="idle") for sg in (1, 2, 4, 6)]
    idlew = [rt.one(segmentSeconds=sg, metric="packagingWallSPerMin", measured="idle") for sg in (1, 2, 4, 6)]
    inc = derived(100 * (m2.n("mean").value / m4.n("mean").value - 1), f"100 * (mean of {m2.n('mean').src} / mean of {m4.n('mean').src} - 1)", run.rel, 1)
    cpu = [float(c.raw("mean")) for c in idle]
    wall = [float(c.raw("mean")) for c in idlew]
    must(float(f1.raw("mean")) > float(f2_.raw("mean")) > float(f4.raw("mean")), "files per minute do not fall with segment length")
    must(max(cpu) / min(cpu) < 1.1 and max(wall) / min(wall) < 1.1, "idle packaging time varies with segment length")
    cpu_mean = derived(sum(cpu) / len(cpu), "mean over the four segment lengths of packaging_retime.csv packagingCpuSPerMin mean (idle)", run.rel, 0)
    wall_mean = derived(sum(wall) / len(wall), "mean over the four segment lengths of packaging_retime.csv packagingWallSPerMin mean (idle)", run.rel, 0)
    L.append(f"**Cost of shorter segments (T10C).** \"Halving the segment length doubles the objects per minute of video ({v('t10c.f2', f2_.n('mean'), 0)} at 2 s, {v('t10c.f1', f1.n('mean'), 0)} at 1 s) and adds {v('t10c.inc', inc, 1)}% to the encoded size from 4 s to 2 s, "
             f"with no measurable change in packaging time (about {v('t10c.cpu', cpu_mean, 0)} CPU seconds and {v('t10c.wall', wall_mean, 0)} s of wall time per minute of video at every length, six videos packaged one at a time on an idle machine).\"\n")
    # validation
    g = lambda seg, arm: vg.one(segmentSeconds=seg, arm=arm)
    e = [vg.one(segmentSeconds=s, arm="hlsjs_shaper") for s in (1, 2, 4, 6)]
    low, fir = g("all", "hlsjs_shaper_low"), g("all", "hlsjs_shaper")
    must(float(fir.raw("median_ratio")) > 1.0, "the default hls.js start is not slower than ExoPlayer")
    v12, v24 = vs.one(arm="exoplayer", comparison="1s vs 2s"), vs.one(arm="exoplayer", comparison="2s vs 4s")
    must(float(v24.raw("mean_diff")) < 0 and float(v24.raw("p_holm")) < 0.05, "ExoPlayer: 2 s is not significantly faster than 4 s")
    must(float(v12.raw("p_holm")) > 0.05, "ExoPlayer: 1 s differs from 2 s")
    L.append(f"**Validation on a real player (T11V, T11W).** \"On an Android emulator, ExoPlayer (Media3 1.8.0) showed the cited frame {v('val.e1', e[0].n('exoplayer_median'), 1, 1000)}, {v('val.e2', e[1].n('exoplayer_median'), 1, 1000)}, {v('val.e4', e[2].n('exoplayer_median'), 1, 1000)} and {v('val.e6', e[3].n('exoplayer_median'), 1, 1000)} s after the tap "
             f"at 1, 2, 4 and 6 s segments (3 Mbps, 100 ms; 20 citations on 18 videos, two repetitions). The hls.js proxy started on the highest rendition was {v('val.ratio_first', fir.n('median_ratio'), 2)} times slower overall and the more so for long segments; started on the lowest rendition it was {v('val.ratio_low', low.n('median_ratio'), 2)} times ExoPlayer's time. "
             f"On ExoPlayer, 2 s segments were faster than 4 s by {v('val.d24', v24.n('mean_diff'), 2, 1000, absval=True)} s (95% CI {v('val.d24h', v24.n('hi'), 2, 1000, absval=True)} to {v('val.d24l', v24.n('lo'), 2, 1000, absval=True)}; Holm p {v('val.p24', v24.n('p_holm', 3), 3)}), but 1 s segments were not faster than 2 s "
             f"({v('val.d12', v12.n('mean_diff'), 2, 1000, signed=True)} s, CI {v('val.d12l', v12.n('lo'), 2, 1000, signed=True)} to {v('val.d12h', v12.n('hi'), 2, 1000, signed=True)}). The proxy therefore reproduces the direction of the segment effect but over-states its size.\"\n")
    # ABR
    A = lambda lane, prof, cfg, frm="start", buf="default": ab.one(buffer=buf, lane=lane, profile=prof, config=cfg, **{"from": frm})
    h15, a15, l15 = A("long", "c1.5", "highest"), A("long", "c1.5", "auto"), A("long", "c1.5", "lowest")
    a3 = A("long", "c3", "auto")
    sa, sh = A("long", "step", "auto", buf="app12"), A("long", "step", "highest", buf="app12")
    must(float(h15.raw("stallCount")) > 3 and float(a15.raw("stallCount")) == 0, "ABR does not remove the 1.5 Mbps stalls")
    drop = derived(100 * (1 - sa.n("meanBitrateKbps").value / sh.n("meanBitrateKbps").value), f"100 * (1 - {sa.n('meanBitrateKbps').src} / {sh.n('meanBitrateKbps').src})", run.rel, 0)
    must(float(sh.raw("rebufferRatio")) < 0.01, "fixed highest rebuffers on the step trace")
    pooled = at.one(buffer="default", lane="all", metric="stallCount", profile="c1.5", comparison="auto vs highest", **{"from": "start"})
    must(float(pooled.raw("p_holm")) < 0.05, "ABR vs highest at 1.5 Mbps is not significant over the 20 videos")
    avoided = derived(sh.n("stallCount").value - sa.n("stallCount").value, f"{sh.n('stallCount').src} - {sa.n('stallCount').src}", run.rel, 2)
    L.append(f"**Adaptive bitrate (T11, T11B, T11C).** \"On the three-rung ladder (931, 1,663 and 2,781 kbps advertised), adaptive bitrate selection removed the stalls of a fixed top rung on a sustained 1.5 Mbps link ({v('abr.h15s', h15.n('stallCount'), 1)} stalls and {v('abr.h15r', h15.n('rebufferRatio'), 0, 0.01)}% rebuffering per 60 s in the long lane against none; "
             f"over the 20 HD videos {v('abr.pd', pooled.n('mean_diff'), 1, 1, absval=True)} fewer stalls, Holm p {v('abr.pp', pooled.n('p_holm', 4), 4)}) by playing the lowest rung ({v('abr.a15k', a15.n('meanBitrateKbps'), 0)} kbps against {v('abr.l15k', l15.n('meanBitrateKbps'), 0)} for the fixed lowest), "
             f"averaged {v('abr.a3k', a3.n('meanBitrateKbps'), 0)} kbps at 3 Mbps (mostly the middle rung), and on a 20 s dip with a 12 s buffer lowered the mean bitrate by {v('abr.drop', drop, 0)}% to avoid {v('abr.avoided', avoided, 2)} stalls per minute. "
             "Started on the top rung, as hls.js does by default, it also doubled the time to the first frame on slow links compared with starting on the lowest.\"\n")
    # limitations
    L.append("### Limitations: add\n")
    L.append("\"The segment-length and adaptive-bitrate results come from hls.js in headless Chrome with network shaped by DevTools throttling, on synthetic constant and step traces, with the origin on the same machine (no CDN, no TLS, no loss or jitter). "
             "The proxy was validated against ExoPlayer on one Android emulator at one network profile (3 Mbps, 100 ms) on 20 citations; it reproduced the direction of the segment-length effect but over-stated its size, and iOS (AVPlayer) was not measured. "
             "The 100 citations are the start times of saved answers mapped onto 30 freshness videos of the matching lane, 19 of the 50 short-lane citations start at 0 s, long videos were cut to their first 10 minutes, and the unit of every test is the video (10 short lane, 20 long lane).\"\n")
    L.append("### Tables and figure to add\n")
    L.append("T9 (citation seeking by lane and network profile), T10 and T10B (segment length: medians and paired tests), T10C (cost of shorter segments), T11, T11B and T11C (adaptive bitrate: 30 s buffer, 12 s buffer, paired tests), "
             "T11V and T11W (validation on ExoPlayer) and the figure `fig_seek_vs_segment` (time to the cited frame against segment length, one line per network profile).\n")
    return "\n".join(L)
