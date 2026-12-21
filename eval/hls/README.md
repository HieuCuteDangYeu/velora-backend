# HLS experiments (Goal 11): citation seeking, segment length, adaptive bitrate

Everything here is local. The test bucket is a folder of copies of the 30 CC BY freshness videos (`~/hls-test-bucket`, outside the repository, deleted at the end);
production media, buckets and settings are never touched. Results go to `eval/results/hls/<timestamp>/` with a `manifest.json`.

| file | role |
|---|---|
| `prod_profile.cjs`, `prod_profile.test.cjs` | loads the production encoder source (`apps/media-processing-service`) and returns its ladder and ffmpeg arguments; 5 known-answer tests |
| `package.py` | packages each video at 1, 2, 4 and 6 s segments with the production arguments (only the segment length changes), logs packaging time, files and bytes |
| `build_citations.py` | 100 saved citations (50 short lane, 50 long lane) mapped onto the 30 videos; numbers only, no answer text |
| `server.cjs`, `shaper.cjs` | static origin; constant-rate shaping proxy used for the Android validation |
| `web/player.html`, `session.cjs` | instrumented hls.js page and the Playwright driver with CDP throttling |
| `run_sessions.cjs` | the session matrix (`--kind seek\|start\|abr`); a fresh browser every 200 sessions, retries, resumable |
| `validate.cjs`, `android-validator/` | the same citations in ExoPlayer (Media3 1.8.0) on an Android emulator with a real tap, against hls.js |
| `finalize_logs.py` | de-duplicates, sorts and gzips the session logs |
| `hls_metrics.py`, `analyze.py` | metric definitions and the analysis; statistics come from `eval/stats` |
| `make_manifest.py` | writes `manifest.json` |

Tests: `python3 -B -m unittest test_hls_metrics test_analyze` and `node prod_profile.test.cjs`.

## Rerun the analysis from the saved logs

    python3 -B eval/hls/analyze.py eval/results/hls/<timestamp>            # writes the csv files
    python3 -B eval/hls/analyze.py eval/results/hls/<timestamp> --check    # fails if the committed csv files differ

## Rerun the experiments (needs ffmpeg, node, Google Chrome and the 30 source videos)

    cd eval/hls && npm ci
    python3 -B package.py ...                      # see the header of package.py
    node run_sessions.cjs --bucket <bucket> --citations <run>/citations.json --out <run> --kind seek --segs 1,2,4,6
    node run_sessions.cjs ... --kind start --segs 1,2,4,6
    node run_sessions.cjs ... --kind abr --buffers default,app12
    python3 -B finalize_logs.py <run>
