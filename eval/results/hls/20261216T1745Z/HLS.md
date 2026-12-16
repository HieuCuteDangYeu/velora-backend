# HLS experiments: citation seeking, segment length and adaptive bitrate (Goal 11)

Numbers on this page are printed by `eval/hls/report.py` from the csv files that `eval/hls/analyze.py` writes from the saved session logs; the paper build (`eval/paper`) reads the same files for tables T9 to T11 and the figure. Read `NOTES.md` for how the runs were done, what deviates from the brief and what went wrong on the way.

## 0. What production does (read from the repository, not measured)

- **Ladder.** Profile `balanced` (the default; no `MEDIA_*` override is set in the repository). A source gets every rung it is at least as large as, so an HD source gets 360p 640x360 at 750 kbps video + 96 kbps audio, 540p 960x540 at 1400 kbps video + 112 kbps audio, 720p 1280x720 at 2400 kbps video + 128 kbps audio. A 720x576 source gets one rung: 360p 640x360 at 750 kbps. 10 of the 30 test videos are 720x576, so they have a single rendition and nothing for ABR to choose.
- **Codecs and container.** H.264 main level 4.0 yuv420p, AAC 48 kHz, MPEG-TS segments, independent_segments. Encoder preset `veryfast`, output at most 30 frames per second.
- **Keyframes.** GOP = fps x segment seconds, keyint_min equal, scenecut off, forced keyframe at every segment boundary. Source: `apps/media-processing-service/src/infrastructure/services/ffmpeg-arguments.ts` (`-g`, `-keyint_min`, `-sc_threshold`, `-force_key_frames expr:gte(t,n_forced*segmentSeconds)`, `-hls_time`).
- **Segment length per lane.** 2 s for the short lane (a video of at most 180 s), 4 s for the long lane (`MEDIA_SHORT_HLS_SEGMENT_SECONDS` 1 to 10, default 2; `MEDIA_LONG_HLS_SEGMENT_SECONDS` 2 to 20, default 4). The configuration does not allow a 1 s long lane.
- **Master playlist.** Variants are written highest first (`hls-master-playlist.ts`), so a player that starts on the first listed variant starts on the highest rendition. hls.js and AVPlayer do; ExoPlayer, in our emulator runs, started on a low rendition.
- **How the app seeks to a citation.** Velora-Mobile plays HLS through `expo-video` 3.0.16. Tapping a citation queues an initial seek (`queueReelInitialSeek`) that sets `player.currentTime = startTime` once the duration is known and at least 240 ms after the player is created. That is an **exact-time seek** on both platforms (ExoPlayer `seekTo(ms)` with default seek parameters on Android; AVPlayer with zero tolerance on iOS). The client does not seek to a segment start; segment length changes how much has to be downloaded and decoded before the cited frame can be shown, not where the player lands.

## 1. Citation seeking (T9)

Time from the seek call to the first frame shown at the cited moment, exact seek, production segment length (short lane 2 s, long lane 4 s), 100 citations mapped onto the 30 videos, per network profile. Median [95% CI by video], p95 and max over citations; seconds. Two start policies of the hls.js proxy (see section 5 for which one matches Android).

**default start (first listed rendition, the highest)**

| lane | network | n | median [95% CI] | p95 | max | KB per seek (median) | largest offset (ms) |
|---|---|---|---|---|---|---|---|
| short (2 s) | 1.5 Mbps / 150 ms | 50 | 2.93 [1.94, 4.09] | 5.27 | 5.37 | 461 | 80 |
| short (2 s) | 3 Mbps / 100 ms | 50 | 1.73 [1.13, 2.34] | 3.40 | 3.48 | 209 | 80 |
| short (2 s) | 8 Mbps / 50 ms | 50 | 0.61 [0.39, 1.05] | 1.57 | 1.60 | 185 | 260 |
| short (2 s) | 8 -> 1.5 -> 8 Mbps | 50 | 0.04 [0.02, 0.09] | 2.83 | 3.07 | 0 | 80 |
| long (4 s) | 1.5 Mbps / 150 ms | 50 | 7.53 [4.90, 9.29] | 11.75 | 12.15 | 1308 | 30 |
| long (4 s) | 3 Mbps / 100 ms | 50 | 3.98 [3.05, 5.42] | 7.11 | 7.42 | 1092 | 30 |
| long (4 s) | 8 Mbps / 50 ms | 50 | 1.70 [1.17, 2.66] | 3.26 | 3.51 | 554 | 30 |
| long (4 s) | 8 -> 1.5 -> 8 Mbps | 50 | 3.17 [1.77, 4.75] | 5.45 | 5.72 | 554 | 30 |

**start on the lowest rendition**

| lane | network | n | median [95% CI] | p95 | max | KB per seek (median) | largest offset (ms) |
|---|---|---|---|---|---|---|---|
| short (2 s) | 1.5 Mbps / 150 ms | 50 | 1.74 [1.16, 2.26] | 2.88 | 2.96 | 255 | 260 |
| short (2 s) | 3 Mbps / 100 ms | 50 | 0.98 [0.66, 1.28] | 2.24 | 3.40 | 143 | 80 |
| short (2 s) | 8 Mbps / 50 ms | 50 | 0.40 [0.20, 0.75] | 1.21 | 1.51 | 175 | 80 |
| short (2 s) | 8 -> 1.5 -> 8 Mbps | 50 | 0.03 [0.02, 0.07] | 2.72 | 3.31 | 0 | 80 |
| long (4 s) | 1.5 Mbps / 150 ms | 50 | 4.24 [3.31, 5.13] | 6.18 | 7.38 | 720 | 180 |
| long (4 s) | 3 Mbps / 100 ms | 50 | 2.81 [2.09, 3.43] | 4.38 | 4.57 | 904 | 180 |
| long (4 s) | 8 Mbps / 50 ms | 50 | 1.19 [0.81, 1.87] | 2.37 | 2.52 | 554 | 30 |
| long (4 s) | 8 -> 1.5 -> 8 Mbps | 50 | 3.16 [1.61, 4.74] | 5.31 | 5.51 | 551 | 30 |

**Plain reading.** At 3 Mbps the median citation seek takes 1.73 s in the short lane and 3.98 s in the long lane with the default hls.js start, and 0.98 s and 2.81 s when the player starts on the lowest rendition; it roughly doubles at 1.5 Mbps and falls to a few tenths of a second at 8 Mbps. The shown frame is within 260 ms of the cited start on the three constant networks, so an exact seek always lands where the citation says; what varies is the wait.

**Paper sentence.** "Opening a citation takes a median of 0.98 s in the short lane and 2.81 s in the long lane at 3 Mbps when the player starts on the lowest rendition (1.73 s and 3.98 s when it starts on the highest), and the first frame shown is always within 260 ms of the cited moment (hls.js proxy, 100 citations on 30 videos, network shaped; Table T9)."

**Step trace (8 -> 1.5 -> 8 Mbps).** The citation is tapped 1 s after the drop to 1.5 Mbps, in a session that has been playing for 11 s with a 30 s forward buffer. In the short lane the median seek downloads no bytes at all (the cited position is already buffered), so the step rows of the short lane measure a seek inside the buffer and are close to zero for most citations, with a few seconds for the rest; the long lane, whose citations are further into the video, shows a real wait (median {f2(sec(d.seek('first', 'long', 4, 'step')))} s at 4 s segments). Read the step rows as a warm-session case, not as a replacement for the constant rows; NOTES.md has the share of seeks that were inside the buffer.

## 2. Segment length trade-off (T10, T10B, figure `fig_seek_vs_segment`)

The same 100 citations opened on the same videos repackaged at 1, 2, 4 and 6 s segments (same ladder, same encoder settings, a forced keyframe at every segment boundary). Median seconds from the seek call to the cited frame, exact seek, all 100 citations.

**default start (first listed rendition, the highest)**

| network | 1 s | 2 s | 4 s | 6 s | 1 s vs 2 s (Holm p) | 2 s vs 4 s (Holm p) |
|---|---|---|---|---|---|---|
| 1.5 Mbps / 150 ms | 1.74 [1.49, 2.12] | 3.06 [2.73, 3.97] | 5.95 [4.80, 7.82] | 8.63 [6.77, 11.77] | -1.45 s (0.0008) | -3.00 s (0.0008) |
| 3 Mbps / 100 ms | 1.02 [0.86, 1.32] | 1.92 [1.49, 2.28] | 3.32 [2.62, 4.53] | 4.61 [3.58, 6.31] | -0.86 s (0.0008) | -1.77 s (0.0008) |
| 8 Mbps / 50 ms | 0.48 [0.31, 0.57] | 0.74 [0.54, 1.09] | 1.30 [1.01, 2.06] | 1.72 [1.41, 2.83] | -0.34 s (0.0008) | -0.78 s (0.0008) |
| 8 -> 1.5 -> 8 Mbps | 0.72 [0.06, 1.24] | 0.67 [0.08, 1.62] | 0.47 [0.08, 2.48] | 0.34 [0.11, 3.09] | -0.37 s (0.0008) | -0.78 s (0.0008) |

**start on the lowest rendition**

| network | 1 s | 2 s | 4 s | 6 s | 1 s vs 2 s (Holm p) | 2 s vs 4 s (Holm p) |
|---|---|---|---|---|---|---|
| 1.5 Mbps / 150 ms | 1.24 [1.15, 1.32] | 2.20 [1.78, 2.30] | 4.05 [3.04, 4.66] | 5.44 [4.06, 6.79] | -0.82 s (0.0008) | -1.75 s (0.0008) |
| 3 Mbps / 100 ms | 0.72 [0.68, 0.76] | 1.22 [1.01, 1.42] | 2.23 [1.69, 2.95] | 2.85 [2.09, 3.54] | -0.55 s (0.0008) | -1.17 s (0.0008) |
| 8 Mbps / 50 ms | 0.32 [0.27, 0.42] | 0.57 [0.43, 0.76] | 1.00 [0.78, 1.43] | 1.30 [0.93, 1.93] | -0.31 s (0.0008) | -0.54 s (0.0008) |
| 8 -> 1.5 -> 8 Mbps | 0.72 [0.06, 1.21] | 0.58 [0.06, 1.63] | 0.29 [0.07, 2.24] | 0.34 [0.10, 3.10] | -0.38 s (0.0008) | -0.76 s (0.0008) |

If the client had instead seeked to the start of the segment holding the cited moment, the frame shown would be earlier than the citation by (absolute offset, all citations, any network):

| segment length | median (s) | p95 (s) | max (s) |
|---|---|---|---|
| 1 s | 0.38 | 0.90 | 0.98 |
| 2 s | 0.61 | 1.82 | 1.91 |
| 4 s | 1.33 | 3.81 | 3.91 |
| 6 s | 2.17 | 5.71 | 5.90 |

**Step trace.** The medians of the step rows do not fall with shorter segments (default start: 0.72, 0.67, 0.47, 0.34 s at 1, 2, 4, 6 s) because most short-lane seeks in a warm session land inside the buffer and cost nothing, and the distribution is bimodal; the paired mean differences still favour shorter segments (2 s against 4 s -0.78 s, 1 s against 2 s -0.37 s, Holm p 0.0008 and 0.0008). The medians in the figure are therefore not a good summary of the step line.

**Plain reading.** On every constant network a shorter segment gets the cited frame on screen sooner, and the paired video-level tests agree for 1 s against 2 s and 2 s against 4 s (all Holm p below 0.05, every interval below zero). At 3 Mbps, halving 4 s to 2 s saves 1.17 s per citation when the player starts low and 1.77 s with the default start; halving 2 s to 1 s saves 0.55 s and 0.86 s.

**Paper sentence.** "Shortening the segment from 4 s to 2 s reduced the time to the cited frame by 1.17 s on average at 3 Mbps when the player starts on the lowest rendition (95% CI 0.95 to 1.40 s; video-level sign-flip test, Holm p 0.0008), and from 2 s to 1 s by a further 0.55 s; a client that seeked to the segment start instead of the exact time would show a frame a median of 0.61 s early at 2 s segments and 1.33 s early at 4 s."

## 3. What a shorter segment costs (T10C)

Per minute of packaged video (mean over the 30 videos; HD sources have 3 renditions, SD sources 1) and startup delay (tap to first frame at position 0, median over videos, 3 Mbps / 100 ms).

| segment length | files per minute | playlist KB per minute | segment MB per minute | packaging CPU s per minute | startup, default start (s) | startup, start low (s) |
|---|---|---|---|---|---|---|
| 1 s | 141.5 | 5.11 | 25.28 | 46.4 | 0.85 | 0.65 |
| 2 s | 71.6 | 2.65 | 23.93 | 43.3 | 1.12 | 0.90 |
| 4 s | 36.6 | 1.42 | 23.19 | 49.7 | 2.27 | 1.44 |
| 6 s | 24.6 | 1.00 | 22.90 | 50.6 | 3.53 | 1.96 |

Packaging cost measured again on an otherwise idle machine, one ffmpeg at a time, for six videos (3 short lane, 3 long lane, 600 s excerpts) against the same six videos in the main packaging run (two workers, other jobs running). Mean per video minute:

| segment length | CPU s per minute, idle | CPU s per minute, main run | wall s per minute, idle | wall s per minute, main run |
|---|---|---|---|---|
| 1 s | 56.0 | 66.1 | 12.2 | 15.0 |
| 2 s | 55.4 | 66.8 | 12.0 | 15.5 |
| 4 s | 57.3 | 76.4 | 12.4 | 18.1 |
| 6 s | 57.5 | 74.0 | 12.4 | 17.3 |

**Plain reading.** Halving the segment length doubles the number of files (142 per minute at 1 s, 72 at 2 s, 37 at 4 s) and grows the encoded bytes by 5.6% from 2 s to 1 s and 3.2% from 4 s to 2 s, because every segment starts with a keyframe. Packaging CPU time per video minute stays between 43 and 51 s at every length in the main run and between 55 and 58 s on the idle machine (wall time 12.0 to 12.4 s per minute), so the encoder pays nothing measurable for the shorter segments; startup is also faster with shorter segments (0.85 s at 1 s, 1.12 s at 2 s, 2.27 s at 4 s).

**Paper sentence.** "Halving the segment length doubles the number of objects per minute of video (72 at 2 s, 142 at 1 s) and adds 3.2% to the encoded size from 4 s to 2 s, with no measurable change in packaging time (on an idle 16-core machine about 57 CPU seconds and 12 s of wall time per minute of video at every segment length)."

## 4. Adaptive bitrate quality of experience (T11, T11B, T11C)

60 s of playback in hls.js on the 20 HD videos (7 short lane, 13 long lane; the 10 SD videos have one rendition), for each network profile, from the start of the video and from a citation, with four configurations: ABR starting on the first listed rendition (the highest; hls.js default), ABR starting on the lowest, the lowest fixed, the highest fixed. Means over videos; forward buffer 30 s (hls.js default) in the first block, 12 s (the app's own setting) in the second. Stalls are interruptions after the first frame, including the one that happens when a cited moment sits at the end of a segment and the next one has not arrived.

**Forward buffer 30 s (hls.js default)**

*from the start of the video*

| lane | network | configuration | startup (s) | stalls per 60 s | videos that stalled | rebuffer % | mean kbps | switches |
|---|---|---|---|---|---|---|---|---|
| short | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 3.13 | 0.00 | 0/7 | 0.0 | 996 | 1.0 |
| short | 1.5 Mbps / 150 ms | ABR, starts low | 1.44 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed lowest | 1.44 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed highest | 3.12 | 6.14 | 7/7 | 34.5 | 2781 | 0.0 |
| short | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 1.72 | 0.00 | 0/7 | 0.0 | 1702 | 1.0 |
| short | 3 Mbps / 100 ms | ABR, starts low | 0.87 | 0.00 | 0/7 | 0.0 | 1614 | 1.0 |
| short | 3 Mbps / 100 ms | fixed lowest | 0.87 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 3 Mbps / 100 ms | fixed highest | 1.70 | 0.43 | 1/7 | 0.2 | 2781 | 0.0 |
| short | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 0.77 | 0.00 | 0/7 | 0.0 | 2781 | 0.0 |
| short | 8 Mbps / 50 ms | ABR, starts low | 0.44 | 0.00 | 0/7 | 0.0 | 2719 | 1.0 |
| short | 8 Mbps / 50 ms | fixed lowest | 0.44 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 8 Mbps / 50 ms | fixed highest | 0.77 | 0.00 | 0/7 | 0.0 | 2781 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 0.76 | 0.00 | 0/7 | 0.0 | 2781 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 0.45 | 0.00 | 0/7 | 0.0 | 2719 | 1.0 |
| short | 8 -> 1.5 -> 8 Mbps | fixed lowest | 0.44 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | fixed highest | 0.77 | 0.00 | 0/7 | 0.0 | 2781 | 0.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 6.29 | 0.00 | 0/13 | 0.0 | 1069 | 1.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts low | 2.52 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed lowest | 2.54 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed highest | 6.28 | 4.77 | 12/13 | 30.7 | 2781 | 0.0 |
| long | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 3.29 | 0.00 | 0/13 | 0.0 | 1742 | 1.0 |
| long | 3 Mbps / 100 ms | ABR, starts low | 1.42 | 0.00 | 0/13 | 0.0 | 1602 | 1.0 |
| long | 3 Mbps / 100 ms | fixed lowest | 1.42 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 3 Mbps / 100 ms | fixed highest | 3.28 | 0.23 | 1/13 | 0.3 | 2781 | 0.0 |
| long | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 1.36 | 0.00 | 0/13 | 0.0 | 2781 | 0.0 |
| long | 8 Mbps / 50 ms | ABR, starts low | 0.65 | 0.00 | 0/13 | 0.0 | 2656 | 1.0 |
| long | 8 Mbps / 50 ms | fixed lowest | 0.66 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 8 Mbps / 50 ms | fixed highest | 1.36 | 0.00 | 0/13 | 0.0 | 2781 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 1.36 | 0.00 | 0/13 | 0.0 | 2781 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 0.65 | 0.00 | 0/13 | 0.0 | 2656 | 1.0 |
| long | 8 -> 1.5 -> 8 Mbps | fixed lowest | 0.64 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | fixed highest | 1.37 | 0.00 | 0/13 | 0.0 | 2781 | 0.0 |

*from a citation*

| lane | network | configuration | startup (s) | stalls per 60 s | videos that stalled | rebuffer % | mean kbps | switches |
|---|---|---|---|---|---|---|---|---|
| short | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 4.27 | 0.57 | 4/7 | 0.7 | 949 | 0.3 |
| short | 1.5 Mbps / 150 ms | ABR, starts low | 2.46 | 0.57 | 4/7 | 0.7 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed lowest | 2.47 | 0.57 | 4/7 | 0.7 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed highest | 5.96 | 7.29 | 5/7 | 28.6 | 2781 | 0.0 |
| short | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 2.70 | 0.43 | 3/7 | 0.5 | 1674 | 0.3 |
| short | 3 Mbps / 100 ms | ABR, starts low | 1.54 | 0.14 | 1/7 | 0.3 | 1639 | 0.7 |
| short | 3 Mbps / 100 ms | fixed lowest | 1.40 | 0.14 | 1/7 | 0.1 | 931 | 0.0 |
| short | 3 Mbps / 100 ms | fixed highest | 3.18 | 3.00 | 4/7 | 2.7 | 2781 | 0.0 |
| short | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 1.36 | 0.14 | 1/7 | 0.1 | 2775 | 0.3 |
| short | 8 Mbps / 50 ms | ABR, starts low | 1.10 | 0.14 | 1/7 | 0.1 | 2752 | 0.9 |
| short | 8 Mbps / 50 ms | fixed lowest | 0.66 | 0.14 | 1/7 | 0.0 | 931 | 0.0 |
| short | 8 Mbps / 50 ms | fixed highest | 1.35 | 0.14 | 1/7 | 0.1 | 2781 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 1.36 | 0.14 | 1/7 | 0.1 | 2742 | 0.9 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 1.08 | 0.29 | 2/7 | 0.2 | 2742 | 0.7 |
| short | 8 -> 1.5 -> 8 Mbps | fixed lowest | 0.66 | 0.14 | 1/7 | 0.0 | 931 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | fixed highest | 1.37 | 0.14 | 1/7 | 0.1 | 2781 | 0.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 8.47 | 0.38 | 5/13 | 1.3 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts low | 4.53 | 0.38 | 5/13 | 1.2 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed lowest | 4.52 | 0.38 | 5/13 | 1.2 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed highest | 11.64 | 3.77 | 11/13 | 34.1 | 2781 | 0.0 |
| long | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 5.11 | 0.38 | 5/13 | 1.0 | 1655 | 0.3 |
| long | 3 Mbps / 100 ms | ABR, starts low | 3.18 | 0.38 | 5/13 | 0.9 | 1652 | 0.3 |
| long | 3 Mbps / 100 ms | fixed lowest | 2.45 | 0.31 | 4/13 | 0.3 | 931 | 0.0 |
| long | 3 Mbps / 100 ms | fixed highest | 6.03 | 3.85 | 7/13 | 5.7 | 2781 | 0.0 |
| long | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 2.46 | 0.15 | 2/13 | 0.2 | 2755 | 0.5 |
| long | 8 Mbps / 50 ms | ABR, starts low | 1.82 | 0.08 | 1/13 | 0.0 | 2745 | 0.6 |
| long | 8 Mbps / 50 ms | fixed lowest | 1.06 | 0.08 | 1/13 | 0.0 | 931 | 0.0 |
| long | 8 Mbps / 50 ms | fixed highest | 2.47 | 0.31 | 4/13 | 0.4 | 2781 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 2.47 | 0.15 | 2/13 | 0.2 | 2706 | 1.0 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 1.82 | 0.08 | 1/13 | 0.0 | 2705 | 1.2 |
| long | 8 -> 1.5 -> 8 Mbps | fixed lowest | 1.07 | 0.08 | 1/13 | 0.0 | 931 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | fixed highest | 2.47 | 0.31 | 4/13 | 0.4 | 2781 | 0.0 |

**Forward buffer 12 s (the app's setting)**

*from the start of the video*

| lane | network | configuration | startup (s) | stalls per 60 s | videos that stalled | rebuffer % | mean kbps | switches |
|---|---|---|---|---|---|---|---|---|
| short | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 3.12 | 0.00 | 0/7 | 0.0 | 996 | 1.0 |
| short | 1.5 Mbps / 150 ms | ABR, starts low | 1.43 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed lowest | 1.43 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed highest | 3.12 | 6.43 | 7/7 | 34.9 | 2781 | 0.0 |
| short | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 1.71 | 0.00 | 0/7 | 0.0 | 1702 | 1.0 |
| short | 3 Mbps / 100 ms | ABR, starts low | 0.86 | 0.00 | 0/7 | 0.0 | 1614 | 1.0 |
| short | 3 Mbps / 100 ms | fixed lowest | 0.86 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 3 Mbps / 100 ms | fixed highest | 1.70 | 0.43 | 1/7 | 0.2 | 2781 | 0.0 |
| short | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 0.76 | 0.00 | 0/7 | 0.0 | 2781 | 0.0 |
| short | 8 Mbps / 50 ms | ABR, starts low | 0.44 | 0.00 | 0/7 | 0.0 | 2719 | 1.0 |
| short | 8 Mbps / 50 ms | fixed lowest | 0.45 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 8 Mbps / 50 ms | fixed highest | 0.77 | 0.00 | 0/7 | 0.0 | 2781 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 0.75 | 0.00 | 0/7 | 0.0 | 2209 | 3.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 0.45 | 0.00 | 0/7 | 0.0 | 2126 | 4.3 |
| short | 8 -> 1.5 -> 8 Mbps | fixed lowest | 0.44 | 0.00 | 0/7 | 0.0 | 931 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | fixed highest | 0.77 | 0.14 | 1/7 | 0.2 | 2781 | 0.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 6.28 | 0.00 | 0/13 | 0.0 | 1069 | 1.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts low | 2.52 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed lowest | 2.53 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed highest | 6.27 | 4.85 | 12/13 | 31.7 | 2781 | 0.0 |
| long | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 3.27 | 0.00 | 0/13 | 0.0 | 1742 | 1.0 |
| long | 3 Mbps / 100 ms | ABR, starts low | 1.42 | 0.00 | 0/13 | 0.0 | 1602 | 1.0 |
| long | 3 Mbps / 100 ms | fixed lowest | 1.41 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 3 Mbps / 100 ms | fixed highest | 3.30 | 0.23 | 1/13 | 0.3 | 2781 | 0.0 |
| long | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 1.37 | 0.00 | 0/13 | 0.0 | 2781 | 0.0 |
| long | 8 Mbps / 50 ms | ABR, starts low | 0.64 | 0.00 | 0/13 | 0.0 | 2656 | 1.0 |
| long | 8 Mbps / 50 ms | fixed lowest | 0.65 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 8 Mbps / 50 ms | fixed highest | 1.37 | 0.00 | 0/13 | 0.0 | 2781 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 1.38 | 0.00 | 0/13 | 0.0 | 2269 | 2.4 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 0.66 | 0.00 | 0/13 | 0.0 | 2114 | 3.4 |
| long | 8 -> 1.5 -> 8 Mbps | fixed lowest | 0.64 | 0.00 | 0/13 | 0.0 | 931 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | fixed highest | 1.38 | 0.15 | 2/13 | 0.2 | 2781 | 0.0 |

*from a citation*

| lane | network | configuration | startup (s) | stalls per 60 s | videos that stalled | rebuffer % | mean kbps | switches |
|---|---|---|---|---|---|---|---|---|
| short | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 4.28 | 0.57 | 4/7 | 0.7 | 949 | 0.3 |
| short | 1.5 Mbps / 150 ms | ABR, starts low | 2.49 | 0.57 | 4/7 | 0.7 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed lowest | 2.46 | 0.57 | 4/7 | 0.7 | 931 | 0.0 |
| short | 1.5 Mbps / 150 ms | fixed highest | 5.99 | 7.29 | 5/7 | 28.6 | 2781 | 0.0 |
| short | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 2.69 | 0.43 | 3/7 | 0.5 | 1674 | 0.3 |
| short | 3 Mbps / 100 ms | ABR, starts low | 1.46 | 0.14 | 1/7 | 0.3 | 1633 | 0.9 |
| short | 3 Mbps / 100 ms | fixed lowest | 1.41 | 0.14 | 1/7 | 0.1 | 931 | 0.0 |
| short | 3 Mbps / 100 ms | fixed highest | 3.18 | 3.00 | 4/7 | 2.7 | 2781 | 0.0 |
| short | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 1.35 | 0.14 | 1/7 | 0.1 | 2770 | 0.6 |
| short | 8 Mbps / 50 ms | ABR, starts low | 1.09 | 0.14 | 1/7 | 0.1 | 2747 | 1.0 |
| short | 8 Mbps / 50 ms | fixed lowest | 0.66 | 0.14 | 1/7 | 0.0 | 931 | 0.0 |
| short | 8 Mbps / 50 ms | fixed highest | 1.34 | 0.14 | 1/7 | 0.1 | 2781 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 1.36 | 0.14 | 1/7 | 0.1 | 2234 | 3.0 |
| short | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 1.10 | 0.14 | 1/7 | 0.1 | 2187 | 3.6 |
| short | 8 -> 1.5 -> 8 Mbps | fixed lowest | 0.67 | 0.14 | 1/7 | 0.0 | 931 | 0.0 |
| short | 8 -> 1.5 -> 8 Mbps | fixed highest | 1.35 | 0.14 | 1/7 | 0.1 | 2781 | 0.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts high (hls.js default) | 8.46 | 0.38 | 5/13 | 1.3 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | ABR, starts low | 4.52 | 0.38 | 5/13 | 1.2 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed lowest | 4.53 | 0.38 | 5/13 | 1.2 | 931 | 0.0 |
| long | 1.5 Mbps / 150 ms | fixed highest | 11.62 | 4.00 | 12/13 | 35.3 | 2781 | 0.0 |
| long | 3 Mbps / 100 ms | ABR, starts high (hls.js default) | 5.10 | 0.38 | 5/13 | 1.0 | 1655 | 0.3 |
| long | 3 Mbps / 100 ms | ABR, starts low | 3.10 | 0.38 | 5/13 | 0.9 | 1645 | 0.4 |
| long | 3 Mbps / 100 ms | fixed lowest | 2.44 | 0.31 | 4/13 | 0.3 | 931 | 0.0 |
| long | 3 Mbps / 100 ms | fixed highest | 6.05 | 3.77 | 7/13 | 5.7 | 2781 | 0.0 |
| long | 8 Mbps / 50 ms | ABR, starts high (hls.js default) | 2.47 | 0.15 | 2/13 | 0.2 | 2755 | 0.5 |
| long | 8 Mbps / 50 ms | ABR, starts low | 1.81 | 0.08 | 1/13 | 0.0 | 2745 | 0.6 |
| long | 8 Mbps / 50 ms | fixed lowest | 1.07 | 0.08 | 1/13 | 0.0 | 931 | 0.0 |
| long | 8 Mbps / 50 ms | fixed highest | 2.46 | 0.31 | 4/13 | 0.3 | 2781 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts high (hls.js default) | 2.44 | 0.15 | 2/13 | 0.2 | 2353 | 2.7 |
| long | 8 -> 1.5 -> 8 Mbps | ABR, starts low | 1.81 | 0.08 | 1/13 | 0.0 | 2328 | 2.8 |
| long | 8 -> 1.5 -> 8 Mbps | fixed lowest | 1.06 | 0.08 | 1/13 | 0.0 | 931 | 0.0 |
| long | 8 -> 1.5 -> 8 Mbps | fixed highest | 2.48 | 0.85 | 7/13 | 2.3 | 2781 | 0.0 |

**Paired tests (T11C).** Pooled over the 20 HD videos at 1.5 Mbps, ABR (default start) has 5.25 fewer stalls per minute than fixed highest (95% CI 4.20 to 6.15; video-level sign-flip, Holm p 0.0006).

**What ABR buys on this ladder.** The ladder is narrow: three rungs advertising 931, 1663 and 2781 kbps, and 10 of the 30 videos have only the lowest. ABR buys protection against one failure, a link that cannot carry the top rung: at a constant 1.5 Mbps fixed highest stalls 4.8 times and spends 31% of the minute rebuffering in the long lane, while ABR, with either start, stalls 0 times, at the price of playing the lowest rung (1069 kbps against 931 for fixed lowest, so it gains almost nothing over fixed lowest there). At 3 Mbps it is the only configuration that plays between the lowest and the top rung (1742 kbps mean, mostly the middle rung) and it does so without stalls, where fixed highest stalls in 1 of 13 videos. At 8 Mbps it ends on the top rung, identical to fixed highest. Its costs are the first seconds and some switching: started on the highest rung, as hls.js does by default, it takes 6.3 s to the first frame at 1.5 Mbps against 2.5 s for fixed lowest, and starting low brings it back to 2.5 s. On the step trace (a 20 s dip to 1.5 Mbps, 12 s buffer) fixed highest stalls 0.15 times per minute (0.2% rebuffering) and ABR stalls 0.00 times, but ABR gives up 18% of the mean bitrate with 2.4 switches, so for a dip that short ABR buys almost nothing and costs quality. With only three rungs and 2 to 4 s segments the value of ABR is therefore a floor under bad networks, not a general gain.

**Paper sentence.** "On the three-rung production ladder, adaptive bitrate selection removed the stalls of a fixed top rung on a sustained 1.5 Mbps link (4.8 stalls and 31% rebuffering per 60 s against none) by playing the lowest rung, matched the top rung at 8 Mbps, and averaged 1742 kbps at 3 Mbps (mostly the middle rung); on a 20 s dip to 1.5 Mbps with a 12 s buffer it lowered the mean bitrate by 18% to avoid 0.15 stalls per minute."

## 5. Validation of the proxy on an Android emulator (T11V)

20 citations (10 short lane, 10 long lane, none at 0 s), 2 repetitions, at each of the four segment lengths, opened in ExoPlayer (Media3 1.8.0, the version inside the app's `expo-video`) on an Android 14 x86_64 emulator with a real touch on a button (`adb shell input tap`), and in hls.js through the same constant shaper (3 Mbps, 100 ms). Tap to first frame at the cited moment, median over citations (seconds); ratio is the median of the per-citation ratio hls.js / ExoPlayer.

| segment | n | ExoPlayer | hls.js default start | ratio | hls.js start low | ratio | hls.js with DevTools throttling (as the main runs) | ratio |
|---|---|---|---|---|---|---|---|---|
| all | 80 | 2.30 | 2.97 | 1.39 | 2.10 | 0.89 | 3.09 | 1.27 |
| 1 | 20 | 1.91 | 1.60 | 0.84 | 0.98 | 0.53 | 1.66 | 0.83 |
| 2 | 20 | 2.20 | 3.25 | 1.49 | 1.99 | 0.87 | 2.78 | 1.20 |
| 4 | 20 | 2.61 | 6.45 | 2.28 | 3.59 | 1.14 | 5.19 | 1.73 |
| 6 | 20 | 3.20 | 6.08 | 1.79 | 3.88 | 0.89 | 6.26 | 1.83 |

**Gap.** Over all four segment lengths the default hls.js start is 1.39 times ExoPlayer's tap-to-frame time (mean paired difference +1.45 s, 95% CI +0.64 to +2.19 s), the DevTools-throttled runs used in the main matrix 1.27 times, and hls.js started on the lowest rendition 0.89 times (-0.26 s, CI -0.61 to +0.01, sign-flip p 0.108). The gap depends on the segment length: ExoPlayer takes 1.91, 2.20, 2.61 and 3.20 s at 1, 2, 4 and 6 s; hls.js with the default start 1.60, 3.25, 6.45 and 6.08 s; hls.js started low 0.98, 1.99, 3.59 and 3.88 s.

**Plain reading.** ExoPlayer begins on a low rendition and keeps a roughly constant overhead of about a second for creating the player and the first requests, so it grows more slowly with segment length than hls.js, which by default starts on the highest rendition and must download a large first segment. The hls.js proxy therefore reproduces the direction of the 2 s to 4 s and 4 s to 6 s effects but exaggerates their size, and it shows a gain from 1 s that ExoPlayer does not; the start-low variant is the closer match to Android in absolute terms, the default variant is the closer match to iOS (AVPlayer starts on the first listed variant), which was not validated.

**Paper sentence.** "On an Android emulator, ExoPlayer (Media3 1.8.0) showed the cited frame 1.9, 2.2, 2.6 and 3.2 s after the tap at 1, 2, 4 and 6 s segments (3 Mbps, 100 ms; 20 citations, 2 repetitions). The hls.js proxy, started on the lowest rendition, was within a factor of 0.89 of that overall; started on the highest rendition, as hls.js does by default, it was 1.39 times slower, and increasingly so for longer segments."

## 6. Recommended segment length

**Short lane: keep 2 s.** On the real player (ExoPlayer, 3 Mbps, 18 videos) 1 s is not faster than 2 s (+0.17 s, 95% CI -0.39 to +1.01, Holm p 0.83), while it doubles the objects (142 against 72 per minute) and adds 5.6% bytes. The hls.js proxy does show a gain from 1 s (0.49 s at 3 Mbps when started low), but it is the proxy that over-states segment effects (section 5), and the gain was not detected on ExoPlayer (20 citations, interval wide).

**Long lane: move from 4 s to 2 s.** On ExoPlayer, 2 s is faster than 4 s by 0.51 s on average (95% CI 0.27 to 0.74, Holm p 0.006); on the hls.js proxy by 1.53 s when started low and more with the default start, and the long-lane medians at 3 Mbps are 1.36 s at 2 s against 2.81 s at 4 s (start low). The cost is 2.0 times the objects and 3.2% bytes, with no change in packaging CPU. Going beyond 2 s is not allowed by the configuration for the long lane (`MEDIA_LONG_HLS_SEGMENT_SECONDS` minimum 2) and not supported by the ExoPlayer result. Evidence strength: moderate. The ExoPlayer comparison rests on 20 citations on 18 videos at a single network profile, and 4 s against 6 s on ExoPlayer (0.94 s) shows the same direction.

**What would change this.** Steady-state playback cost of more requests (CDN request cost, connection overhead on a real mobile network), ABR switching granularity at 1 s, and iOS were not measured; the first two could favour longer segments, and the default-start hls.js numbers (closer to AVPlayer) suggest iOS would benefit more from shorter segments than Android.

## 7. Limitations

- **hls.js is a proxy.** The app plays HLS with ExoPlayer (Android) and AVPlayer (iOS). Validation against ExoPlayer on an emulator shows the proxy has the right direction but a different size of effect: it over-states the cost of long segments, by a lot with its default start. iOS was not measured.
- **The emulator is not a phone.** x86_64 software-decoded video on a laptop; decode time, player start-up and network stack differ from a real device. The brief allowed an emulator; a real device was not available.
- **Synthetic traces.** Constant 1.5, 3 and 8 Mbps with fixed RTT, and one 8 -> 1.5 -> 8 Mbps step with 20 s steps. No packet loss, no jitter, no radio-state changes, no cross traffic. DevTools throttling shapes each page's download rate and adds latency per request; it is not `tc`.
- **Home network and localhost origin.** Origin and player ran on the same machine, no CDN, no TLS, no connection setup time on the shaped path; a real CDN adds a first-byte time and caches differently, and TLS adds round trips that make each additional request more expensive, which would reduce the advantage of short segments.
- **Citations are transferred.** The saved answers cite the benchmark videos, not the 30 freshness videos. Each of 100 saved citations (50 short lane, 50 long lane; start times only) was mapped onto a freshness video of its lane: absolute time in the short lane, relative position in the long lane. 19 of the 50 short-lane citations start at 0 s; the sensitivity without them is in `seek_summary.csv` (scope `nonzero`). The unit of every statistic is the video (10 short-lane and 20 long-lane), so the intervals are wide for the short lane.
- **Long videos were cut to 10 minutes** before packaging; seeks beyond 600 s are not covered.
- **Packaging time in the main run** was measured with two ffmpeg workers and other jobs running, which inflates it (about 20 to 30% in CPU time); the idle re-timing of six videos is the figure to quote, and it is flat across segment lengths. The CPU figures depend on this machine (16 logical cores).
- **ABR sessions are 60 s windows on 20 HD videos**; the 10 SD videos have a single rendition. With 7 short-lane videos the smallest attainable p value is 2/128, so short-lane ABR tests have little power; the pooled test over 20 videos is the one to read.
