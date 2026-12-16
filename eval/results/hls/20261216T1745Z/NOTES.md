# Notes on the HLS run (Goal 11)

What was done, what deviates from the brief, what went wrong on the way and how it was handled. The results and their readings are in `HLS.md`; the paper tables read the csv files in this folder.

## What was run

| part | sessions | where it is |
|---|---|---|
| packaging, 30 videos x 4 segment lengths (1, 2, 4, 6 s), production encoder arguments | 120 packages | `packaging.jsonl` |
| packaging re-timing, 6 videos x 4 segment lengths, one ffmpeg at a time on an idle machine | 24 packages | `packaging_retime.jsonl`, `packaging_retime.csv` |
| citation seeking, hls.js in headless Chrome: 2 start policies x 4 segment lengths x 4 network profiles x (exact seek 2 repetitions + segment-start seek 1) x 100 citations | 9,600 | `sessions-seek.jsonl.gz` |
| start-up delay: 2 start policies x 4 segment lengths x 4 profiles x 30 videos x 2 repetitions | 1,920 | `sessions-start.jsonl.gz` |
| ABR: 20 HD videos x 4 profiles x {from start, from a citation} x {ABR high start, ABR low start, fixed lowest, fixed highest} x 2 forward buffers, 60 s each | 1,280 | `sessions-abr.jsonl.gz` |
| validation on an Android emulator: 20 citations x 4 segment lengths x 2 repetitions, four arms (ExoPlayer; hls.js through the same shaper with the default start, with a low start; hls.js with DevTools throttling) | 160 rows per arm | `validation/` |
| repeatability: 300 seek sessions run a second time | 300 | `repeatability.json` |

Analysis: `python3 -B eval/hls/analyze.py eval/results/hls/20261216T1745Z` rewrites every csv from the logs above (about two minutes); `--check` fails if the committed csv files differ. `python3 -B eval/hls/report.py <run>` rewrites `HLS.md`. The same csv files feed the paper tables T9 to T11W.

All sessions in the committed logs finished: no session errored and every seek session showed a frame at the cited moment. Sessions were run in a fixed shuffled order (seed 20261216), so drift of the machine is spread over the conditions that are compared.

## Deviations from the brief

1. **The citations are transferred.** The brief asks for 100 citations from saved answers on the 30 freshness videos. The saved answers cite the benchmark videos, not the freshness videos, so each saved citation (50 short lane from the generation ablation answers, 50 long lane from the diverse-video benchmark answers; only start times are kept, no answer text) was assigned to a freshness video of its lane, round robin in hash order: short lane by absolute start (at most 95 s into a 100 s clip), long lane by relative position times the packaged duration. 10 short-lane and 20 long-lane videos carry the citations, so the video, not the citation, is the unit of every statistic.
2. **19 of the 50 short-lane citations start at 0 s.** The scope `nonzero` in `seek_summary.csv` and `segment_tests.csv` repeats the analysis without them; the segment-length result does not depend on them.
3. **Long videos were cut to their first 600 s** before packaging (stream copy) to keep the experiment to hours instead of days. Seeks beyond 600 s are not covered.
4. **Two start policies of the hls.js proxy.** hls.js starts on the first rendition the master playlist lists, which production writes highest first (AVPlayer behaves the same way); ExoPlayer on the emulator started low. Every seek and start-up session was run with both policies (`first` and `low`) because the Android validation showed that the choice matters (see `HLS.md` section 5). The brief asked for hls.js defaults; they are the `first` rows.
5. **Two forward buffers in the ABR runs.** hls.js keeps 30 s ahead by default, the app asks for 12 s (`preferredForwardBufferDuration`), and a 20 s dip is hidden by a 30 s buffer. Both were run; the default is reported first.
6. **A fourth ABR configuration** (ABR starting on the lowest rendition) was added next to the three the brief lists.
7. **The step trace for seeking is a warm session.** The citation is tapped 1 s after the drop to 1.5 Mbps (at 11 s), in a session that has been playing since 0 s. In the short lane 76 to 88% of those seeks went to a position already in the forward buffer (0 KB downloaded), so the step rows of T9 measure a seek inside the buffer far more often than the constant rows do, and their dependence on segment length is not comparable to the cold rows.
8. **Network shaping is CDP throttling** (`Network.emulateNetworkConditions`: download rate and added latency per request), not `tc`. For the Android validation a constant-rate proxy on the host shapes the traffic instead, because CDP does not reach the emulator.
9. **ABR was run on the 20 HD videos only.** The 10 SD videos (720x576) get one rendition from the production rule (a rung needs a source at least as large), so there is nothing for ABR to choose. The citation start of the "from a citation" runs is capped at duration minus 61 s so that 60 s can be played.
10. **The Android validation used an emulator** (Android 14, API 34, x86_64, 4 virtual cores, software GPU), not a physical phone, and only the 3 Mbps / 100 ms profile. ExoPlayer is Media3 1.8.0, the version inside the app's `expo-video` 3.0.16. iOS was not measured.
11. **Packaging time.** The main packaging ran with two ffmpeg workers while other jobs used the machine (load average up to 17), so its wall times are inflated. CPU time (user plus system of the ffmpeg child) is the figure to read; it was re-measured on an idle machine with one ffmpeg at a time for six videos (`packaging_retime.csv`).

## Problems met and what was done

- **A 0 s citation never showed a frame.** The first-frame rule waited for a `seeking` event, which Chrome does not fire for a seek to the position the player is already at; 7 of 40 test sessions failed. Fixed in `web/frame_rule.js` (a frame counts if its media time is within [target - 0.5 s, target + 1.5 s] and the element is seeking or the target is at most 0.5 s; `frame_rule.test.cjs`).
- **The step trace matched frames that were already on screen.** The same rule was one-sided, so in a session that had been playing for 11 s a seek back to an earlier position could be matched by an old frame (offsets up to 10 s, a seek-to-frame time of 0.02 s). The upper bound of the window fixed this. The 2,400 step sessions were deleted and run again.
- **A lookup of the segment start sent some step sessions to the end of the video.** hls.js re-times fragments once they are parsed, so after 11 s of playback a citation at 0 s fell before the first fragment and the lookup fell through to the last fragment. at least 8 of the 800 step / segment-start sessions (the 99th percentile of the absolute offset was 100 s) had a 100 s offset. The lookup was changed to "the last fragment starting at or before the target, else the first" (identical in a cold session) and the 800 sessions were run again.
- **One long-lived headless Chrome died after about 1,400 sessions.** Every later session failed in a few milliseconds with "Failed to open a new window" and the runner wrote those errors as if they were sessions, so the run looked fast. 4,120 of the first 9,600 seek rows were such errors. They were dropped, and the runner was rewritten to start a fresh browser every 200 sessions, retry a failed session on a new browser and never write an error row; the missing sessions were run again.
- **A second runner started by mistake ran the same sessions** (a SIGTERM did not stop the first). The duplicates were dropped by `finalize_logs.py`, which keeps the first line of each session id; none of the duplicate pairs remained after the error rows were removed.
- **The machine rebooted during the Android validation** (98 of 160 rows done); `validate.cjs` now resumes and the rest was run after the reboot.
- **ExoPlayer first-frame detection.** The frame timestamps of the emulator have an arbitrary offset per run, so the first frame after the seek is detected structurally (the first rendered frame after the `SEEK` position discontinuity), and the player position at that frame equals the cited start to the millisecond.
- **A missed touch.** The first `input tap` of a run can land while the activity is still coming to the front; the driver waits 800 ms and retries when no tap is logged.
- **Stalls that look wrong.** A stall appears in a few 8 Mbps sessions that "cannot" stall. They are real: when the cited moment is near the end of a segment, playback reaches the end before the next segment arrives. They are counted as stalls.

## Repeatability

- Concurrency: 33 comparable sessions run at concurrency 1 and 8 differed by 3 ms on average (sd 71 ms); CPU was not the limit (ten simultaneous 720p playbacks on the fastest profile gave no stall and no dropped frame).
- A random sample of 300 seek sessions, run again at concurrency 6 (the main run used 8 to 24), differed from the original by -0.6 ms on average on the constant profiles and -23 ms on the step trace; the standard deviation of the per-session difference is 223 ms on the constant profiles (a few slow outliers) and 18 ms on the step trace, and the 95th percentile of the absolute difference is 93 ms and 52 ms (`repeatability.json`). The effects reported in `HLS.md` are tens to thousands of milliseconds.
- A drift check on one fixed condition (8 Mbps, 2 s, exact, default start) found the median falling from 841 to 637 ms over the file order of the first partial log. This is the disk cache warming up after packaging; it was not pursued. The order of the sessions is shuffled, so it adds noise to every comparison and does not favour a segment length.

## Cleanup

The test bucket (copies of the 30 videos, the packaged HLS output of all four segment lengths, the idle re-timing bucket and the runner logs, about 22 GB) was deleted after the last measurement; the manifest says so (`videos.testCopiesDeleted`). The source archives under `~/Documents/velora-eval-archives/streaming-videos` were not touched. Production media, buckets and settings were never used. The packaged output is reproducible with `eval/hls/package.py` from the archived sources; the session logs, packaging logs, citations and analysis tables stay in this folder.

## What is not verified

- iOS and AVPlayer; a physical Android phone; other Android versions and decoders.
- Any network other than the four profiles; real mobile radio behaviour; a CDN or TLS on the path.
- Segment lengths above 6 s, and the live-edge or long-form viewing effects of 1 s segments (request overhead over a whole video, connection reuse).
- Whether the citation start times of the saved answers have the same distribution on the freshness videos as on the videos they were written for.
- The validation covers 20 citations on 18 videos; its interval for 1 s against 2 s on ExoPlayer is wide.
